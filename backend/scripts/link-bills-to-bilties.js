require('dotenv').config();

const getDb = require('../db');

async function linkBillsToBilties() {
  const pool = getDb();
  if (!pool) throw new Error('Database connection is not configured.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query(`
      ALTER TABLE IF EXISTS bill_book
        ADD COLUMN IF NOT EXISTS bilty_id INTEGER REFERENCES consignments(id) ON DELETE RESTRICT
    `);
    await client.query(`
      ALTER TABLE IF EXISTS bill_book
        ADD COLUMN IF NOT EXISTS payment_received_date DATE
    `);

    const before = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM bill_book) AS bills,
        (SELECT COUNT(*)::int FROM consignments) AS bilties
    `);
    const bills = await client.query(`
      SELECT b.id, b.bill_no, b.branch_id, b.bilty_id,
             COALESCE(
               json_agg(json_build_object('lr_no', i.lr_no, 'invoice_no', i.invoice_no))
                 FILTER (WHERE i.id IS NOT NULL),
               '[]'::json
             ) AS items
      FROM bill_book b
      LEFT JOIN bill_items i
        ON i.bill_id = b.id AND COALESCE(i.is_deleted, FALSE) = FALSE
      WHERE COALESCE(b.is_deleted, FALSE) = FALSE
      GROUP BY b.id
      ORDER BY b.id
    `);

    let linked = 0;
    let alreadyLinked = 0;
    const unmatched = [];

    for (const bill of bills.rows) {
      if (bill.bilty_id !== null) {
        alreadyLinked += 1;
        continue;
      }

      const items = bill.items;
      if (items.length !== 1) {
        unmatched.push({
          bill_no: bill.bill_no,
          reason: items.length === 0 ? 'Bill has no Bilty item identifiers' : 'Bill contains multiple Bilty items',
          lr_no: items.map((item) => item.lr_no).filter(Boolean).join(', ') || null,
          invoice_no: items.map((item) => item.invoice_no).filter(Boolean).join(', ') || null
        });
        continue;
      }

      const { lr_no: lrNo, invoice_no: invoiceNo } = items[0];
      if (!lrNo || !invoiceNo) {
        unmatched.push({
          bill_no: bill.bill_no,
          reason: 'Bilty No. or invoice no. is missing',
          lr_no: lrNo || null,
          invoice_no: invoiceNo || null
        });
        continue;
      }

      const matches = await client.query(
        `SELECT id
         FROM consignments
         WHERE lr_no = $1
           AND invoice_no = $2
           AND COALESCE(is_deleted, FALSE) = FALSE
         ORDER BY id
         LIMIT 2`,
        [lrNo, invoiceNo]
      );
      if (matches.rows.length !== 1) {
        unmatched.push({
          bill_no: bill.bill_no,
          reason: matches.rows.length === 0 ? 'No exact Bilty No. + invoice no. match' : 'Exact identifiers match multiple bilties',
          lr_no: lrNo,
          invoice_no: invoiceNo
        });
        continue;
      }

      const result = await client.query(
        'UPDATE bill_book SET bilty_id = $1 WHERE id = $2 AND bilty_id IS NULL RETURNING id',
        [matches.rows[0].id, bill.id]
      );
      if (result.rows.length === 1) linked += 1;
      else alreadyLinked += 1;
    }

    const after = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM bill_book) AS bills,
        (SELECT COUNT(*)::int FROM consignments) AS bilties
    `);
    if (
      before.rows[0].bills !== after.rows[0].bills ||
      before.rows[0].bilties !== after.rows[0].bilties
    ) {
      throw new Error('Bill or Bilty row counts changed during linking; transaction rolled back.');
    }

    await client.query('COMMIT');
    console.log(JSON.stringify({
      billCount: after.rows[0].bills,
      biltyCount: after.rows[0].bilties,
      linked,
      alreadyLinked,
      unmatchedCount: unmatched.length,
      unmatched
    }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

linkBillsToBilties().catch((error) => {
  console.error('Bill-to-Bilty linking failed:', error.message);
  process.exitCode = 1;
});
