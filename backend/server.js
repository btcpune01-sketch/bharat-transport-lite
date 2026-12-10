const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const createBranchAuthRouter = require('./routes/branchAuth');
const branchPaymentsRouter = require('./routes/branchPayments');
const registerStationeryRoutes = require('./routes/stationery');
const createBranchAccessMiddleware = require('./middleware/branchAccess');
const getDatabaseUrl = require('./database-url');
const getDb = require('./db');
const { BOOK_TYPES, useStock } = require('./services/stockService');
const defaultBranches = require('./data/defaultBranches');

require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;
const HOST = '0.0.0.0';
app.set('trust proxy', 1);

// ✅ CORS - PERMANENT FIX - Allow all Vercel domains + localhost
const allowedOrigins = [
  process.env.FRONTEND_URL,
  'https://bharat-transport-lite-lemon.vercel.app',
  'https://bharat-transport-lite.vercel.app',
  'https://bharat-transport-lite-iemb.vercel.app',
  'https://bharat-transport-company-72pc1cqft-nakshcargo-1758.vercel.app',
  'https://bharat-transport-v2.pages.dev',
  'http://localhost:3000',
  'http://localhost:5173',
  'null'
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin) || origin.endsWith('.vercel.app')) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Branch-Slug', 'X-Confirm-Record-Deletion']
}));

// Handle OPTIONS preflight requests explicitly
app.options('*', cors());

app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));

const databaseUrl = getDatabaseUrl();
const pool = getDb();
const missingEnv = [
  ...(!process.env.JWT_SECRET ? ['JWT_SECRET'] : [])
];
if (missingEnv.length) {
  console.warn(`Server configuration warning: missing environment variable(s): ${missingEnv.join(', ')}`);
}
if (!databaseUrl) {
  console.warn('Database configuration warning: no PostgreSQL connection URL is configured. Database-backed endpoints will be unavailable.');
}
const invalidDatabaseUrl = Boolean(
  (process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URI) && !databaseUrl
);
if (invalidDatabaseUrl) {
  console.warn('Server configuration warning: PostgreSQL connection URL must use postgres:// or postgresql://.');
}

app.use((req, res, next) => {
  if (req.path === '/api/health') return next();
  if (
    req.method === 'POST' &&
    req.path === '/api/auth/login' &&
    process.env.RECOVERY_USER &&
    process.env.RECOVERY_PASS &&
    process.env.JWT_SECRET
  ) {
    return next();
  }
  if (missingEnv.length) {
    return res.status(503).json({
      error: 'Service is temporarily unavailable because server configuration is incomplete.',
      details: `Configure ${missingEnv.join(' and ')} in the Vercel backend service environment, then redeploy.`,
      missing: missingEnv
    });
  }
  next();
});

pool?.on('connect', () => console.info('PostgreSQL database connection established.'));

const branchAccessMiddleware = createBranchAccessMiddleware(pool);

let migrationStarted = false;
async function ensureMigrationsRun() {
  if (!migrationStarted) {
    migrationStarted = true;
    try {
      await pool.query('SELECT 1');
      await runMigrations();
      await ensureAdminUser();
    } catch (error) {
      migrationStarted = false;
      console.warn(`Database unavailable; skipping serverless migrations: ${error.message}`);
    }
  }
}
app.use(async (req, res, next) => {
  if (req.path === '/api/health') return next();
  if (process.env.VERCEL && databaseUrl && missingEnv.length === 0 && !invalidDatabaseUrl) {
    await ensureMigrationsRun();
  }
  next();
});

app.get('/api/health', (req, res) => {
  res.status(200).json({ ok: true, status: 'healthy', db: 'not_checked', time: new Date().toISOString() });
});

let branchPaymentsSchemaPromise = null;
async function ensureBranchPaymentsSchema() {
  if (!branchPaymentsSchemaPromise) {
    branchPaymentsSchemaPromise = (async () => {
      let client;
      try {
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(71402026)');
        await client.query(`
          CREATE TABLE IF NOT EXISTS branch_payments (
            id BIGSERIAL PRIMARY KEY,
            branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            branch_name TEXT NOT NULL,
            payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
            amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
            type TEXT NOT NULL CHECK (type IN ('given', 'received')),
            payment_mode TEXT NOT NULL CHECK (payment_mode IN ('Cash', 'UPI', 'Bank')),
            notes TEXT,
            created_by TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
            deleted_at TIMESTAMPTZ
          )
        `);
        await client.query('ALTER TABLE branch_payments ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE');
        await client.query('ALTER TABLE branch_payments ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ');
        await client.query(`
          CREATE TABLE IF NOT EXISTS branch_ledger (
            id BIGSERIAL PRIMARY KEY,
            branch_id INTEGER NOT NULL UNIQUE REFERENCES branches(id) ON DELETE RESTRICT,
            branch_name TEXT NOT NULL,
            total_given NUMERIC(14,2) NOT NULL DEFAULT 0,
            total_received NUMERIC(14,2) NOT NULL DEFAULT 0,
            current_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
            last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
        await client.query(`CREATE INDEX IF NOT EXISTS branch_payments_branch_name_idx ON branch_payments (branch_name)`);
        await client.query(`CREATE INDEX IF NOT EXISTS branch_payments_branch_date_idx ON branch_payments (branch_id, payment_date DESC, created_at DESC)`);
        
        await client.query(`
          CREATE OR REPLACE FUNCTION sync_branch_ledger_from_payment()
          RETURNS TRIGGER AS $$
          BEGIN
            INSERT INTO branch_ledger (branch_id, branch_name, total_given, total_received, current_balance, last_updated)
            VALUES (
              NEW.branch_id, NEW.branch_name,
              CASE WHEN NEW.type = 'given' THEN NEW.amount ELSE 0 END,
              CASE WHEN NEW.type = 'received' THEN NEW.amount ELSE 0 END,
              CASE WHEN NEW.type = 'given' THEN NEW.amount ELSE -NEW.amount END,
              NOW()
            )
            ON CONFLICT (branch_id) DO UPDATE SET
              branch_name = EXCLUDED.branch_name,
              total_given = branch_ledger.total_given + EXCLUDED.total_given,
              total_received = branch_ledger.total_received + EXCLUDED.total_received,
              current_balance = (branch_ledger.total_given + EXCLUDED.total_given) - (branch_ledger.total_received + EXCLUDED.total_received),
              last_updated = NOW();
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql
        `);
        await client.query(`DROP TRIGGER IF EXISTS branch_payments_sync_ledger ON branch_payments`);
        await client.query(`CREATE TRIGGER branch_payments_sync_ledger AFTER INSERT ON branch_payments FOR EACH ROW EXECUTE FUNCTION sync_branch_ledger_from_payment()`);
        
        await client.query(`
          INSERT INTO branch_ledger (branch_id, branch_name, total_given, total_received, current_balance, last_updated)
          SELECT p.branch_id, COALESCE(MAX(b.branch_name), MAX(p.branch_name)),
            COALESCE(SUM(CASE WHEN p.type = 'given' THEN p.amount ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN p.type = 'received' THEN p.amount ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN p.type = 'given' THEN p.amount ELSE -p.amount END), 0), NOW()
          FROM branch_payments p LEFT JOIN branches b ON b.id = p.branch_id
          WHERE COALESCE(p.is_deleted, FALSE) = FALSE
          GROUP BY p.branch_id
          ON CONFLICT (branch_id) DO UPDATE SET
            branch_name = EXCLUDED.branch_name, total_given = EXCLUDED.total_given,
            total_received = EXCLUDED.total_received, current_balance = EXCLUDED.current_balance, last_updated = NOW()
        `);
        await client.query('COMMIT');
      } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        branchPaymentsSchemaPromise = null;
        return { rows: [{ count: 0, total: 0 }] };
      } finally {
        if (client) client.release();
      }
    })();
  }
  return branchPaymentsSchemaPromise;
}

app.use('/api/branch-login', createBranchAuthRouter(pool));
app.use('/api/branch/login', createBranchAuthRouter(pool));
app.use('/api/branches/login', createBranchAuthRouter(pool));
app.use('/api/branch-payments', branchPaymentsRouter(pool));

// ==========================================
// SAFE MIGRATION
// ==========================================
async function addColumnIfNotExists(table, column, definition) {
  try {
    const check = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      [table, column]
    );
    if (check.rows.length === 0) {
      await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
      console.log(`  ✅ Added column "${column}" to "${table}"`);
    }
  } catch (err) {
    console.error(`  ⚠️ Error adding ${column} to ${table}:`, err.message);
    throw err;
  }
}

async function widenColumnToText(table, column) {
  try {
    const result = await pool.query(
      `SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      [table, column]
    );
    if (result.rows.length === 0 || result.rows[0].data_type === 'text') return;
    await pool.query(`ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE TEXT`);
    console.log(`  ✅ Widened ${table}.${column} to TEXT`);
  } catch (err) {
    console.error(`  ⚠️ Unable to widen ${table}.${column} to TEXT:`, err.message);
  }
}

async function runMigrations() {
  console.log('🏃 Running database migrations...');
  const tables = [
    `CREATE TABLE IF NOT EXISTS branches (id SERIAL PRIMARY KEY, branch_code TEXT UNIQUE NOT NULL, branch_name TEXT NOT NULL, address TEXT, city TEXT, state TEXT, pincode TEXT, phone TEXT, email TEXT, gst_no TEXT, pan_no TEXT, manager_name TEXT, manager_phone TEXT, branch_login_enabled BOOLEAN DEFAULT TRUE, login_credentials JSONB, is_active BOOLEAN DEFAULT TRUE, status TEXT DEFAULT 'active', created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, email TEXT, full_name TEXT, role TEXT DEFAULT 'operator', branch_id INTEGER, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS bill_clear_entries (id SERIAL PRIMARY KEY, bill_id INTEGER NOT NULL REFERENCES bill_book(id) ON DELETE RESTRICT, bill_no TEXT NOT NULL, bilty_no TEXT, party_name TEXT, bill_date DATE, branch_id INTEGER REFERENCES branches(id) ON DELETE RESTRICT, branch_code TEXT, branch_name TEXT, total_bill_amount NUMERIC(14,2) NOT NULL DEFAULT 0, amount_received NUMERIC(14,2) NOT NULL CHECK (amount_received > 0), pending_balance NUMERIC(14,2) NOT NULL DEFAULT 0, payment_date DATE NOT NULL, payment_mode TEXT NOT NULL CHECK (payment_mode IN ('Cash', 'Bank', 'UPI', 'Cheque')), remark TEXT, received_by TEXT NOT NULL, created_by TEXT, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(), is_deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS parties (id SERIAL PRIMARY KEY, party_code TEXT UNIQUE NOT NULL, party_name TEXT NOT NULL, party_type TEXT DEFAULT 'Consignor', address TEXT, city TEXT, state TEXT, pincode TEXT, gst_no TEXT, pan_no TEXT, email TEXT, phone TEXT, mobile TEXT, contact_person TEXT, credit_days INTEGER DEFAULT 0, opening_balance NUMERIC DEFAULT 0, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS customers (id SERIAL PRIMARY KEY, customer_name TEXT NOT NULL, customer_code TEXT UNIQUE, address TEXT, gst_no TEXT, email TEXT, phone TEXT, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS drivers (id SERIAL PRIMARY KEY, driver_code TEXT UNIQUE NOT NULL, driver_name TEXT NOT NULL, father_name TEXT, aadhar_no TEXT, license_no TEXT, license_expiry DATE, phone TEXT, address TEXT, photo_url TEXT, joining_date DATE, status TEXT DEFAULT 'Active', created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS vehicles (id SERIAL PRIMARY KEY, vehicle_no TEXT UNIQUE NOT NULL, vehicle_type TEXT, owner_name TEXT, owner_phone TEXT, rc_expiry DATE, insurance_expiry DATE, fitness_expiry DATE, permit_expiry DATE, puc_expiry DATE, status TEXT DEFAULT 'Active', created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS freight_rates (id SERIAL PRIMARY KEY, from_city TEXT NOT NULL, to_city TEXT NOT NULL, material TEXT, rate_per_kg NUMERIC, rate_per_pkg NUMERIC, min_charge NUMERIC, distance_km NUMERIC, effective_from DATE, effective_to DATE, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS materials (id SERIAL PRIMARY KEY, material_name TEXT UNIQUE NOT NULL, material_code TEXT, hsn_code TEXT, category TEXT, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS routes (id SERIAL PRIMARY KEY, from_city TEXT NOT NULL, to_city TEXT NOT NULL, distance_km NUMERIC, via TEXT, estimated_days INTEGER, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS consignments (id SERIAL PRIMARY KEY, lr_no TEXT NOT NULL, lr_date DATE, branch_id INTEGER, branch_code TEXT, from_name TEXT, to_name TEXT, consignor_code TEXT, consignor_name TEXT, consignor_address TEXT, consignor_gst TEXT, consignee_code TEXT, consignee_name TEXT, consignee_address TEXT, consignee_gst TEXT, invoice_no TEXT, invoice_date TEXT, po_no TEXT, lorry_no TEXT, driver_name TEXT, driver_mobile TEXT, delivery_type TEXT DEFAULT 'DOOR DELIVERY', packages TEXT, no_of_packages TEXT, method_of_packing TEXT, hsn_code TEXT, actual_weight TEXT, charged_weight TEXT, material_desc TEXT, description TEXT, eway_bill_no TEXT, length TEXT, width TEXT, height TEXT, total_cft TEXT, cft_cmt TEXT, declared_value TEXT, basis_party TEXT, basis_booking TEXT DEFAULT 'TO PAY', rv_no TEXT, rv_dt TEXT, rv_am TEXT, insurance_company TEXT, policy_no TEXT, insurance_amount TEXT, freight TEXT, aoc_percent TEXT, material_mgmt_ch TEXT, material_charges TEXT, collection_charges TEXT, door_dly_charges TEXT, door_delivery TEXT, misc_charges TEXT, grand_total TEXT, status TEXT DEFAULT 'Booked', payment_status TEXT DEFAULT 'Unpaid', mr_no TEXT, pod_status TEXT DEFAULT 'Pending', pod_date DATE, pod_remarks TEXT, from_state TEXT, to_state TEXT, transporter_id TEXT, transporter_name TEXT, eway_valid_upto DATE, created_by TEXT, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS pod_records (id SERIAL PRIMARY KEY, lr_no TEXT NOT NULL, branch_id INTEGER, delivery_date DATE, delivered_by TEXT, receiver_name TEXT, receiver_signature TEXT, receiver_phone TEXT, delivery_remarks TEXT, photo_url TEXT, status TEXT DEFAULT 'Delivered', created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS bill_book (id SERIAL PRIMARY KEY, bill_no TEXT, bill_date DATE, branch_id INTEGER, party_name TEXT, party_code TEXT, party_gst TEXT, party_address TEXT, from_name TEXT, to_name TEXT, consignor_name TEXT, consignee_name TEXT, vehicle_no TEXT, po_no TEXT, bilty_id INTEGER REFERENCES consignments(id) ON DELETE RESTRICT, lr_nos TEXT, amount TEXT, gst_amount TEXT, total_amount TEXT, grand_total NUMERIC DEFAULT 0, advance_received NUMERIC DEFAULT 0, balance_due NUMERIC DEFAULT 0, net_balance NUMERIC DEFAULT 0, trip_subtotal NUMERIC DEFAULT 0, gst_percent NUMERIC DEFAULT 0, invoice_no TEXT, invoice_date DATE, amount_in_words TEXT, payment_mode TEXT, payment_details TEXT, remarks TEXT, status TEXT DEFAULT 'Pending', payment_status TEXT DEFAULT 'Unpaid', payment_received_date DATE, mr_no TEXT, branch_code TEXT, customer_id INTEGER, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(), is_deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMPTZ)`,
    `CREATE TABLE IF NOT EXISTS bill_items (id SERIAL PRIMARY KEY, bill_id INTEGER REFERENCES bill_book(id) ON DELETE RESTRICT, lr_no TEXT, invoice_no TEXT, from_name TEXT, to_name TEXT, weight_mt NUMERIC DEFAULT 0, packages INTEGER DEFAULT 0, freight NUMERIC DEFAULT 0, loading NUMERIC DEFAULT 0, unloading NUMERIC DEFAULT 0, other_charges NUMERIC DEFAULT 0, total NUMERIC DEFAULT 0, created_at TIMESTAMP DEFAULT NOW(), is_deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMPTZ)`,
    `CREATE TABLE IF NOT EXISTS ca_sheet_exports (id SERIAL PRIMARY KEY, month_key TEXT NOT NULL, generated_by TEXT, generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), snapshot JSONB NOT NULL DEFAULT '[]'::jsonb)`,
    `CREATE TABLE IF NOT EXISTS ca_sheet_export_bills (bill_id INTEGER PRIMARY KEY REFERENCES bill_book(id) ON DELETE RESTRICT, normalized_bill_no TEXT NOT NULL UNIQUE, export_id INTEGER NOT NULL REFERENCES ca_sheet_exports(id) ON DELETE RESTRICT, month_key TEXT NOT NULL, bill_no TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS ca_bill_manual_overrides (bill_id INTEGER PRIMARY KEY REFERENCES bill_book(id) ON DELETE RESTRICT, bilty_no TEXT, party_gst TEXT, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CHECK (bilty_no IS NOT NULL OR party_gst IS NOT NULL))`,
    `CREATE TABLE IF NOT EXISTS money_receipts (id SERIAL PRIMARY KEY, mr_no TEXT UNIQUE NOT NULL, mr_date DATE NOT NULL, branch_id INTEGER, party_type TEXT NOT NULL, party_name TEXT NOT NULL, bilty_id INTEGER, bilty_lr_no TEXT, bill_id INTEGER, bill_no TEXT, amount NUMERIC NOT NULL, payment_mode TEXT DEFAULT 'Cash', is_advance BOOLEAN DEFAULT FALSE, remarks TEXT, created_by TEXT, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS party_ledger (id SERIAL PRIMARY KEY, party_code TEXT NOT NULL, branch_id INTEGER, transaction_date DATE, transaction_type TEXT, reference_no TEXT, debit NUMERIC DEFAULT 0, credit NUMERIC DEFAULT 0, balance NUMERIC DEFAULT 0, remarks TEXT, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS expenses (id SERIAL PRIMARY KEY, expense_date DATE, branch_id INTEGER, category TEXT, description TEXT, amount NUMERIC, payment_mode TEXT, bill_no TEXT, approved_by TEXT, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS claims (id SERIAL PRIMARY KEY, lr_no TEXT, branch_id INTEGER, claim_date DATE, claim_type TEXT, description TEXT, claim_amount NUMERIC, settled_amount NUMERIC, status TEXT DEFAULT 'Open', remarks TEXT, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS commissions (id SERIAL PRIMARY KEY, lr_no TEXT, branch_id INTEGER, agent_name TEXT, commission_percent NUMERIC, commission_amount NUMERIC, status TEXT DEFAULT 'Pending', paid_date DATE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS notifications (id SERIAL PRIMARY KEY, lr_no TEXT, party_name TEXT, phone TEXT, email TEXT, message TEXT, type TEXT, status TEXT DEFAULT 'Pending', sent_at TIMESTAMP, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS audit_logs (id SERIAL PRIMARY KEY, action TEXT NOT NULL, module TEXT NOT NULL, record_id TEXT, details TEXT, performed_by TEXT, branch_id INTEGER, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS gate_passes (id SERIAL PRIMARY KEY, pass_no TEXT UNIQUE NOT NULL, branch_id INTEGER, lr_no TEXT, vehicle_no TEXT, driver_name TEXT, driver_mobile TEXT, material_desc TEXT, quantity TEXT, weight TEXT, valid_until DATE, issued_by TEXT, qr_code TEXT, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS gadi_challans (id SERIAL PRIMARY KEY, challan_no TEXT UNIQUE NOT NULL, branch_id INTEGER, lr_no TEXT, vehicle_no TEXT, driver_name TEXT, driver_mobile TEXT, driver_license TEXT, owner_name TEXT, owner_mobile TEXT, broker_name TEXT, broker_mobile TEXT, broker_commission TEXT, from_place TEXT, to_place TEXT, material_desc TEXT, weight TEXT, packages TEXT, bilty_date DATE, consignor_name TEXT, consignee_name TEXT, freight_amount NUMERIC, advance_paid NUMERIC, balance_due NUMERIC, toll_expense NUMERIC, diesel_expense NUMERIC, other_expense NUMERIC, tds_deduction NUMERIC, net_payable NUMERIC, issue_date DATE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS document_stock (id SERIAL PRIMARY KEY, document_type TEXT UNIQUE NOT NULL, total_stock INTEGER DEFAULT 0, used_count INTEGER DEFAULT 0, last_updated TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS stationery_stock_batches (
      id SERIAL PRIMARY KEY,
      book_type TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0),
      start_no TEXT NOT NULL,
      end_no TEXT NOT NULL,
      supplier_name TEXT,
      bill_no TEXT,
      source TEXT NOT NULL DEFAULT 'direct',
      cost NUMERIC(14,2),
      stock_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS stationery_stocks (
      id SERIAL PRIMARY KEY,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
      book_type TEXT NOT NULL,
      total_assigned INTEGER NOT NULL DEFAULT 0 CHECK (total_assigned >= 0),
      used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
      remaining INTEGER NOT NULL DEFAULT 0 CHECK (remaining >= 0),
      start_serial TEXT,
      end_serial TEXT,
      current_running_serial TEXT,
      supplier TEXT,
      cost NUMERIC(14,2),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, book_type),
      CHECK (total_assigned = used + remaining)
    )`,
    `CREATE TABLE IF NOT EXISTS stationery_stock_history (
      id BIGSERIAL PRIMARY KEY,
      branch_id INTEGER REFERENCES branches(id) ON DELETE RESTRICT,
      book_type TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('assigned', 'used', 'requested')),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      remaining INTEGER,
      reference TEXT,
      performed_by TEXT,
      notes TEXT,
      source TEXT,
      master_remaining INTEGER,
      start_serial TEXT,
      end_serial TEXT,
      current_running_serial TEXT,
      bilty_no TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS stationery_requests (
      id SERIAL PRIMARY KEY,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
      book_type TEXT NOT NULL,
      qty INTEGER NOT NULL CHECK (qty > 0),
      reason TEXT NOT NULL,
      urgency TEXT NOT NULL CHECK (urgency IN ('low', 'medium', 'high')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      requested_by TEXT,
      reviewed_by TEXT,
      reviewed_at TIMESTAMPTZ,
      date TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS stock_items (id SERIAL PRIMARY KEY, item_code VARCHAR(30) UNIQUE, item_name VARCHAR(100) NOT NULL, item_type VARCHAR(30), unit VARCHAR(20) DEFAULT 'sheets', min_level INTEGER DEFAULT 50, critical_level INTEGER DEFAULT 20, urgent_level INTEGER DEFAULT 10, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS stock_history (id SERIAL PRIMARY KEY, stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT, action TEXT NOT NULL, document_number TEXT, used_by TEXT, date DATE NOT NULL DEFAULT CURRENT_DATE, branch_id INTEGER, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS trips (id SERIAL PRIMARY KEY, trip_no TEXT UNIQUE NOT NULL, trip_date DATE, branch_id INTEGER, vehicle_no TEXT, driver_name TEXT, driver_mobile TEXT, from_branch TEXT, to_branch TEXT, via_hub TEXT, expected_departure DATE, expected_arrival DATE, distance_km NUMERIC, estimated_days INTEGER, status TEXT DEFAULT 'Planning', remarks TEXT, created_by TEXT, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS rate_contracts (id SERIAL PRIMARY KEY, branch_id INTEGER, party_code TEXT, from_city TEXT NOT NULL, to_city TEXT NOT NULL, rate_type TEXT DEFAULT 'per_kg', rate_per_kg NUMERIC, rate_per_pkg NUMERIC, fixed_rate NUMERIC, min_charge NUMERIC, weight_from NUMERIC, weight_to NUMERIC, effective_from DATE NOT NULL, effective_to DATE, is_active BOOLEAN DEFAULT TRUE, remarks TEXT, created_by TEXT, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`
  ];

  for (const sql of tables) {
    try { await pool.query(sql); } catch (err) { console.error('Table error:', err.message); }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS document_series (
      id SERIAL PRIMARY KEY,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
      series_type TEXT NOT NULL CHECK (series_type IN ('bilty', 'bill')),
      prefix TEXT NOT NULL,
      start_number BIGINT NOT NULL CHECK (start_number > 0),
      end_number BIGINT NOT NULL CHECK (end_number >= start_number),
      digit_width INTEGER NOT NULL DEFAULT 1 CHECK (digit_width > 0),
      last_used_number BIGINT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    DO $$
    DECLARE
      item RECORD;
    BEGIN
      FOR item IN
        SELECT conrelid::regclass AS table_name, conname
        FROM pg_constraint
        WHERE contype = 'u'
          AND conrelid IN ('consignments'::regclass, 'bill_book'::regclass)
          AND (
            (conrelid = 'consignments'::regclass AND conkey = ARRAY[
              (SELECT attnum FROM pg_attribute WHERE attrelid = 'consignments'::regclass AND attname = 'lr_no')
            ]::smallint[])
            OR
            (conrelid = 'bill_book'::regclass AND conkey = ARRAY[
              (SELECT attnum FROM pg_attribute WHERE attrelid = 'bill_book'::regclass AND attname = 'bill_no')
            ]::smallint[])
          )
      LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.table_name, item.conname);
      END LOOP;
    END $$;
  `);
  await pool.query(`
    DO $$
    DECLARE
      item RECORD;
    BEGIN
      FOR item IN
        SELECT ns.nspname AS schema_name, tbl.relname AS table_name, idx.relname AS index_name
        FROM pg_index AS indexes
        JOIN pg_class AS tbl ON tbl.oid = indexes.indrelid
        JOIN pg_class AS idx ON idx.oid = indexes.indexrelid
        JOIN pg_namespace AS ns ON ns.oid = tbl.relnamespace
        JOIN pg_attribute AS attr ON attr.attrelid = tbl.oid AND attr.attnum = indexes.indkey[0]
        WHERE indexes.indisunique AND NOT indexes.indisprimary
          AND indexes.indnatts = 1
          AND (
            (tbl.relname = 'consignments' AND attr.attname = 'lr_no')
            OR (tbl.relname = 'bill_book' AND attr.attname = 'bill_no')
          )
      LOOP
        EXECUTE format('DROP INDEX %I.%I', item.schema_name, item.index_name);
      END LOOP;
    END $$;
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS consignments_branch_lr_number_idx ON consignments (branch_id, LOWER(lr_no));
    CREATE INDEX IF NOT EXISTS bill_book_branch_bill_number_idx ON bill_book (branch_id, LOWER(bill_no));
    CREATE INDEX IF NOT EXISTS bill_book_ca_date_idx
      ON bill_book (bill_date, id);
    CREATE INDEX IF NOT EXISTS bill_book_ca_bill_no_idx
      ON bill_book (UPPER(TRIM(bill_no)));
    CREATE INDEX IF NOT EXISTS document_series_branch_type_idx ON document_series (branch_id, series_type);
    CREATE UNIQUE INDEX IF NOT EXISTS document_series_one_active_branch_type_idx
      ON document_series (branch_id, series_type) WHERE is_active = TRUE
  `);

  await pool.query(`CREATE TABLE IF NOT EXISTS manifests (id SERIAL PRIMARY KEY, manifest_no TEXT UNIQUE NOT NULL, manifest_date DATE NOT NULL, branch_id INTEGER, from_branch TEXT, to_branch TEXT, vehicle_no TEXT, driver_name TEXT, driver_mobile TEXT, status TEXT DEFAULT 'Created', remarks TEXT, created_by TEXT, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS manifest_items (id SERIAL PRIMARY KEY, manifest_id INTEGER REFERENCES manifests(id) ON DELETE RESTRICT, lr_no TEXT NOT NULL, branch_id INTEGER, created_at TIMESTAMP DEFAULT NOW())`);
  await pool.query(`
    DO $$
    DECLARE
      foreign_key RECORD;
      safe_definition TEXT;
    BEGIN
      FOR foreign_key IN
        SELECT conrelid::regclass AS table_name, conname, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint
        WHERE contype = 'f'
          AND confdeltype IN ('c', 'n', 'd')
          AND connamespace = current_schema()::regnamespace
      LOOP
        safe_definition := regexp_replace(
          foreign_key.definition,
          ' ON DELETE (CASCADE|SET NULL|SET DEFAULT)',
          ' ON DELETE RESTRICT',
          'i'
        );
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', foreign_key.table_name, foreign_key.conname);
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', foreign_key.table_name, foreign_key.conname, safe_definition);
      END LOOP;
    END $$;
  `);
  for (const table of [
    'branches', 'customers', 'parties', 'vehicles', 'consignments', 'bill_book',
    'money_receipts', 'gadi_challans', 'bill_items', 'manifests', 'manifest_items', 'trips',
    'rate_contracts', 'users'
  ]) {
    await addColumnIfNotExists(table, 'is_deleted', 'BOOLEAN NOT NULL DEFAULT FALSE');
    await addColumnIfNotExists(table, 'deleted_at', 'TIMESTAMPTZ');
  }
  await pool.query(`
    INSERT INTO document_stock (document_type, total_stock) VALUES
      ('bilty', 500), ('mr', 500), ('gadi_challan', 500),
      ('billing', 1500), ('gate_pass', 300), ('pod', 300)
    ON CONFLICT (document_type) DO NOTHING
  `);
  await addColumnIfNotExists('stock_items', 'name', 'TEXT');
  await addColumnIfNotExists('stock_items', 'type', 'TEXT');
  await addColumnIfNotExists('stock_items', 'total_quantity', 'INTEGER');
  await addColumnIfNotExists('stock_items', 'used_quantity', 'INTEGER');
  await addColumnIfNotExists('stock_items', 'remaining_quantity', 'INTEGER');
  await addColumnIfNotExists('stock_items', 'low_stock_limit', 'INTEGER DEFAULT 10');
  await addColumnIfNotExists('stock_items', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('stationery_stock_batches', 'bill_no', 'TEXT');
  await addColumnIfNotExists('stationery_stock_batches', 'source', "TEXT NOT NULL DEFAULT 'direct'");
  await addColumnIfNotExists('stationery_stock_history', 'source', 'TEXT');
  await addColumnIfNotExists('stationery_stock_history', 'master_remaining', 'INTEGER');
  await addColumnIfNotExists('stationery_stocks', 'start_serial', 'TEXT');
  await addColumnIfNotExists('stationery_stocks', 'end_serial', 'TEXT');
  await addColumnIfNotExists('stationery_stocks', 'current_running_serial', 'TEXT');
  await addColumnIfNotExists('stationery_stocks', 'supplier', 'TEXT');
  await addColumnIfNotExists('stationery_stocks', 'cost', 'NUMERIC(14,2)');
  await addColumnIfNotExists('stationery_stocks', 'created_at', 'TIMESTAMPTZ NOT NULL DEFAULT NOW()');
  await addColumnIfNotExists('stationery_stock_history', 'start_serial', 'TEXT');
  await addColumnIfNotExists('stationery_stock_history', 'end_serial', 'TEXT');
  await addColumnIfNotExists('stationery_stock_history', 'current_running_serial', 'TEXT');
  await addColumnIfNotExists('stationery_stock_history', 'bilty_no', 'TEXT');
  const legacySeries = await pool.query(
    `SELECT branch_id, book_type, start_serial, end_serial
     FROM stationery_stocks
     WHERE book_type IN ('bilty_book', 'bill_book')
       AND start_serial IS NOT NULL AND end_serial IS NOT NULL`
  );
  for (const legacy of legacySeries.rows) {
    const seriesType = legacy.book_type === 'bilty_book' ? 'bilty' : 'bill';
    const startMatch = String(legacy.start_serial).match(/^(.*?)(\d+)$/);
    const endMatch = String(legacy.end_serial).match(/^(.*?)(\d+)$/);
    if (!startMatch || !endMatch || startMatch[1] !== endMatch[1]) continue;
    const existingSeries = await pool.query(
      'SELECT id FROM document_series WHERE branch_id = $1 AND series_type = $2 LIMIT 1',
      [legacy.branch_id, seriesType]
    );
    if (existingSeries.rowCount) continue;
    const startNumber = BigInt(startMatch[2]);
    const endNumber = BigInt(endMatch[2]);
    const escapedPrefix = startMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sourceTable = seriesType === 'bilty' ? 'consignments' : 'bill_book';
    const sourceColumn = seriesType === 'bilty' ? 'lr_no' : 'bill_no';
    const usedResult = await pool.query(
      `SELECT COALESCE(MAX((regexp_match(${sourceColumn}, $2))[1]::BIGINT), $3) AS last_used
       FROM ${sourceTable}
       WHERE branch_id = $1 AND ${sourceColumn} ~ $2
         AND (regexp_match(${sourceColumn}, $2))[1]::BIGINT BETWEEN $4 AND $5`,
      [legacy.branch_id, `^${escapedPrefix}([0-9]+)$`, String(startNumber - 1n),
        startNumber.toString(), endNumber.toString()]
    );
    const lastUsed = BigInt(usedResult.rows[0]?.last_used || (startNumber - 1n));
    await pool.query(
      `INSERT INTO document_series
         (branch_id, series_type, prefix, start_number, end_number, digit_width, last_used_number, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'migration')`,
      [legacy.branch_id, seriesType, startMatch[1], startNumber.toString(), endNumber.toString(),
        startMatch[2].length, lastUsed.toString()]
    );
  }
  await pool.query(`
    ALTER TABLE stationery_stock_history
      DROP CONSTRAINT IF EXISTS stationery_stock_history_action_check,
      ADD CONSTRAINT stationery_stock_history_action_check
        CHECK (action IN ('assigned', 'used', 'requested', 'added', 'updated', 'correction'))
  `);
  await pool.query(`
    UPDATE stock_items SET
      item_type = CASE item_type
        WHEN 'bilty' THEN 'bilty_book'
        WHEN 'bill' THEN 'bill_book'
        WHEN 'mr' THEN 'mr_book'
        WHEN 'challan' THEN 'challan_book'
        ELSE item_type
      END
    WHERE item_type IN ('bilty', 'bill', 'mr', 'challan')
  `);
  await pool.query(`
    WITH ranked_books AS (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY item_type ORDER BY id) AS row_number
      FROM stock_items
      WHERE item_type IN ('bilty_book', 'bill_book', 'mr_book', 'challan_book', 'lr_copy_book')
    )
    UPDATE stock_items AS item
    SET is_active = FALSE
    FROM ranked_books
    WHERE item.id = ranked_books.id AND ranked_books.row_number > 1
  `);
  await pool.query(`
    UPDATE stock_items SET
      name = COALESCE(name, item_name),
      type = item_type,
      total_quantity = CASE item_type
        WHEN 'bilty_book' THEN COALESCE(total_quantity, 100)
        WHEN 'bill_book' THEN COALESCE(total_quantity, 100)
        WHEN 'mr_book' THEN COALESCE(total_quantity, 50)
        WHEN 'challan_book' THEN COALESCE(total_quantity, 50)
        ELSE COALESCE(total_quantity, 0)
      END,
      used_quantity = COALESCE(used_quantity, 0),
      remaining_quantity = GREATEST(
        CASE item_type
          WHEN 'bilty_book' THEN COALESCE(total_quantity, 100)
          WHEN 'bill_book' THEN COALESCE(total_quantity, 100)
          WHEN 'mr_book' THEN COALESCE(total_quantity, 50)
          WHEN 'challan_book' THEN COALESCE(total_quantity, 50)
          ELSE COALESCE(total_quantity, 0)
        END - COALESCE(used_quantity, 0), 0
      ),
      low_stock_limit = COALESCE(low_stock_limit, 10)
    WHERE item_type IN ('bilty_book', 'bill_book', 'mr_book', 'challan_book')
      AND is_active = TRUE
  `);
  await pool.query(`
    INSERT INTO stock_items (item_code, item_name, item_type, name, type, unit, total_quantity, used_quantity, remaining_quantity, low_stock_limit)
    SELECT seed.item_code, seed.item_name, seed.item_type, seed.item_name, seed.item_type, 'Pages', seed.quantity, 0, seed.quantity, 10
    FROM (VALUES
      ('DOC-BILTY', 'Bilty Book (BTC)', 'bilty_book', 100),
      ('DOC-BILL', 'Bill Book', 'bill_book', 100),
      ('DOC-MR', 'MR Book (Money Receipt)', 'mr_book', 50),
      ('DOC-CHALLAN', 'Gadi Challan Book', 'challan_book', 50)
    ) AS seed(item_code, item_name, item_type, quantity)
    WHERE NOT EXISTS (SELECT 1 FROM stock_items existing WHERE existing.item_type = seed.item_type)
    ON CONFLICT (item_code) DO NOTHING
  `);
  await pool.query(`
    INSERT INTO stock_items (item_code, item_name, item_type, name, type, unit, total_quantity, used_quantity, remaining_quantity, low_stock_limit)
    SELECT seed.item_code, seed.item_name, seed.item_type, seed.item_name, seed.item_type,
      seed.unit, seed.quantity, 0, seed.quantity, 10
    FROM (VALUES
      ('ST-A4-PAPER', 'A4 Paper Reams', 'a4_paper_reams', 'Reams', 100),
      ('ST-PRINTER-INK', 'Printer Ink (Black)', 'printer_ink_black', 'Cartridges', 50),
      ('ST-DOT-MATRIX', 'Dot Matrix Ribbon', 'dot_matrix_ribbon', 'Ribbons', 40),
      ('ST-ENVELOPES', 'Envelopes (Large)', 'envelopes_large', 'Pieces', 500),
      ('ST-STAPLER-PINS', 'Stapler Pins', 'stapler_pins', 'Boxes', 100),
      ('ST-FILE-FOLDERS', 'File Folders', 'file_folders', 'Pieces', 200),
      ('ST-CARBON-PAPER', 'Carbon Paper', 'carbon_paper', 'Pieces', 150),
      ('ST-STAMP-PAD', 'Stamp Pad', 'stamp_pad', 'Pieces', 20),
      ('ST-PEN-MARKER', 'Pen / Marker', 'pen_marker', 'Pieces', 80)
    ) AS seed(item_code, item_name, item_type, unit, quantity)
    WHERE NOT EXISTS (SELECT 1 FROM stock_items existing WHERE existing.item_type = seed.item_type)
    ON CONFLICT (item_code) DO NOTHING
  `);
  await pool.query(`
    UPDATE stock_items SET
      used_quantity = CASE item_type
        WHEN 'bilty_book' THEN (SELECT COUNT(*) FROM consignments)
        WHEN 'bill_book' THEN (SELECT COUNT(*) FROM bill_book)
        WHEN 'mr_book' THEN (SELECT COUNT(*) FROM money_receipts)
        WHEN 'challan_book' THEN (SELECT COUNT(*) FROM gadi_challans)
        ELSE COALESCE(used_quantity, 0)
      END
    WHERE item_type IN ('bilty_book', 'bill_book', 'mr_book', 'challan_book')
      AND is_active = TRUE
  `);
  await pool.query(`
    UPDATE stock_items
    SET remaining_quantity = GREATEST(COALESCE(total_quantity, 0) - COALESCE(used_quantity, 0), 0)
    WHERE item_type IN ('bilty_book', 'bill_book', 'mr_book', 'challan_book')
      AND is_active = TRUE
  `);
  await pool.query(`
    INSERT INTO stationery_stock_batches (book_type, quantity, available_quantity, start_no, end_no, source)
    SELECT item.item_type, GREATEST(COALESCE(item.total_quantity, 0), 0),
      GREATEST(COALESCE(item.remaining_quantity, 0), 0), 'LEGACY-' || item.id, 'LEGACY-' || item.id, 'legacy'
    FROM stock_items AS item
    WHERE item.is_active = TRUE
      AND item.item_type IN (
        'bilty_book', 'bill_book', 'mr_book', 'challan_book',
        'a4_paper_reams', 'printer_ink_black', 'dot_matrix_ribbon', 'envelopes_large',
        'stapler_pins', 'file_folders', 'carbon_paper', 'stamp_pad', 'pen_marker'
      )
      AND NOT EXISTS (
        SELECT 1 FROM stationery_stock_batches AS batch WHERE batch.book_type = item.item_type
      )
  `);
  
  console.log('🔧 Adding missing columns...');
  await addColumnIfNotExists('branches', 'address', 'TEXT');
  await addColumnIfNotExists('branches', 'city', 'TEXT');
  await addColumnIfNotExists('branches', 'state', 'TEXT');
  await addColumnIfNotExists('branches', 'pincode', 'TEXT');
  await addColumnIfNotExists('branches', 'phone', 'TEXT');
  await addColumnIfNotExists('branches', 'email', 'TEXT');
  await addColumnIfNotExists('branches', 'gst_no', 'TEXT');
  await addColumnIfNotExists('branches', 'pan_no', 'TEXT');
  await addColumnIfNotExists('branches', 'manager_name', 'TEXT');
  await addColumnIfNotExists('branches', 'manager_phone', 'TEXT');
  await addColumnIfNotExists('branches', 'branch_login_enabled', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('branches', 'login_credentials', 'JSONB');
  await addColumnIfNotExists('branches', 'branch_visible_password', "TEXT NOT NULL DEFAULT ''");
  await addColumnIfNotExists('branches', 'url_slug', 'TEXT');
  await addColumnIfNotExists('branches', 'status', "TEXT DEFAULT 'active'");
  await addColumnIfNotExists('branches', 'incharge_name', 'TEXT');
  await addColumnIfNotExists('branches', 'incharge_username', 'TEXT');
  await addColumnIfNotExists('branches', 'incharge_password', 'TEXT');
  await addColumnIfNotExists('branches', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await pool.query(`ALTER TABLE branches ALTER COLUMN branch_login_enabled SET DEFAULT TRUE`);
  await pool.query(`UPDATE branches SET status = 'active' WHERE status IS NULL OR status = ''`);
  await pool.query(`
    UPDATE branches
    SET url_slug = trim(both '-' from lower(regexp_replace(trim(branch_name), '[^a-zA-Z0-9]+', '-', 'g')))
    WHERE url_slug IS NULL OR url_slug = ''
  `);
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMP DEFAULT NOW())');
  const branchLoginMigration = await pool.query(
    "SELECT name FROM schema_migrations WHERE name = 'enable_default_branch_logins'"
  );
  if (!branchLoginMigration.rows.length) {
    await pool.query(
      `UPDATE branches
       SET branch_login_enabled = TRUE
       WHERE lower(COALESCE(url_slug, '')) = ANY($1)
          OR upper(COALESCE(branch_code, '')) = ANY($2)
          OR trim(both '-' from lower(regexp_replace(trim(COALESCE(city, '')), '[^a-zA-Z0-9]+', '-', 'g'))) = ANY($1)`,
      [defaultBranches.map((branch) => branch.slug), defaultBranches.map((branch) => branch.code)]
    );
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('enable_default_branch_logins')");
  }
  for (const branch of defaultBranches) {
    await pool.query(
      `INSERT INTO branches
         (branch_code, branch_name, city, url_slug, branch_login_enabled, is_active, status)
       SELECT $1, $2, $2, $3, TRUE, TRUE, 'active'
       WHERE NOT EXISTS (
         SELECT 1 FROM branches
         WHERE lower(COALESCE(url_slug, '')) = $3
            OR upper(COALESCE(branch_code, '')) = $1
            OR trim(both '-' from lower(regexp_replace(trim(COALESCE(city, '')), '[^a-zA-Z0-9]+', '-', 'g'))) = $3
       )`,
      [branch.code, branch.name, branch.slug]
    );
  }
  await addColumnIfNotExists('users', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('users', 'full_name', 'TEXT');
  await addColumnIfNotExists('users', 'role', "TEXT DEFAULT 'operator'");
  await addColumnIfNotExists('users', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('users', 'email', 'TEXT');
  await addColumnIfNotExists('parties', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('parties', 'party_type', "TEXT DEFAULT 'Consignor'");
  await addColumnIfNotExists('parties', 'city', 'TEXT');
  await addColumnIfNotExists('parties', 'state', 'TEXT');
  await addColumnIfNotExists('parties', 'pincode', 'TEXT');
  await addColumnIfNotExists('parties', 'pan_no', 'TEXT');
  await addColumnIfNotExists('parties', 'mobile', 'TEXT');
  await addColumnIfNotExists('parties', 'contact_person', 'TEXT');
  await addColumnIfNotExists('parties', 'credit_days', 'INTEGER DEFAULT 0');
  await addColumnIfNotExists('parties', 'opening_balance', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('customers', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('customers', 'branch_id', 'INTEGER REFERENCES branches(id)');
  await addColumnIfNotExists('customers', 'mobile', 'TEXT');
  await addColumnIfNotExists('customers', 'whatsapp', 'TEXT');
  await addColumnIfNotExists('customers', 'city', 'TEXT');
  await addColumnIfNotExists('customers', 'state', 'TEXT');
  await addColumnIfNotExists('customers', 'pincode', 'TEXT');
  await addColumnIfNotExists('customers', 'pan_no', 'TEXT');
  await addColumnIfNotExists('customers', 'customer_type', "TEXT DEFAULT 'Cash'");
  await addColumnIfNotExists('customers', 'credit_limit', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('customers', 'credit_days', 'INTEGER DEFAULT 0');
  await addColumnIfNotExists('customers', 'opening_balance', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('drivers', 'status', "TEXT DEFAULT 'Active'");
  await addColumnIfNotExists('drivers', 'phone', 'TEXT');
  await addColumnIfNotExists('drivers', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('vehicles', 'status', "TEXT DEFAULT 'Active'");
  await addColumnIfNotExists('vehicles', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('money_receipts', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('money_receipts', 'updated_at', 'TIMESTAMP DEFAULT NOW()');
  await addColumnIfNotExists('money_receipts', 'created_by', 'TEXT');
  await addColumnIfNotExists('consignments', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('consignments', 'branch_code', 'TEXT');
  await addColumnIfNotExists('bill_book', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('bill_book', 'branch_code', 'TEXT');
  await addColumnIfNotExists('bill_book', 'created_by', 'TEXT');
  await addColumnIfNotExists('consignments', 'pod_status', "TEXT DEFAULT 'Pending'");
  await addColumnIfNotExists('consignments', 'pod_date', 'DATE');
  await addColumnIfNotExists('consignments', 'pod_remarks', 'TEXT');
  await addColumnIfNotExists('consignments', 'updated_at', 'TIMESTAMP DEFAULT NOW()');
  await addColumnIfNotExists('consignments', 'payment_status', "TEXT DEFAULT 'Unpaid'");
  await addColumnIfNotExists('consignments', 'payment_type', 'TEXT');
  await addColumnIfNotExists('consignments', 'cleared_at', 'TIMESTAMPTZ');
  await addColumnIfNotExists('consignments', 'cleared_by', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_active', 'BOOLEAN DEFAULT FALSE');
  await addColumnIfNotExists('consignments', 'mr_party_name', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_amount', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('consignments', 'mr_payment_mode', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_remarks', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_date', 'DATE');
  await addColumnIfNotExists('consignments', 'mr_party_type', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_is_advance', 'BOOLEAN DEFAULT FALSE');
  await addColumnIfNotExists('consignments', 'mr_bilty_id', 'INTEGER');
  await addColumnIfNotExists('consignments', 'mr_bilty_lr_no', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_bill_id', 'INTEGER');
  await addColumnIfNotExists('consignments', 'mr_bill_no', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_created_by', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_no', 'TEXT');
  await addColumnIfNotExists('consignments', 'from_state', 'TEXT');
  await addColumnIfNotExists('consignments', 'to_state', 'TEXT');
  await addColumnIfNotExists('consignments', 'transporter_id', 'TEXT');
  await addColumnIfNotExists('consignments', 'transporter_name', 'TEXT');
  await addColumnIfNotExists('consignments', 'eway_valid_upto', 'DATE');
  await addColumnIfNotExists('consignments', 'no_of_packages', 'TEXT');
  await addColumnIfNotExists('consignments', 'package_count', 'INTEGER');
  await addColumnIfNotExists('consignments', 'actual_weight', 'TEXT');
  await addColumnIfNotExists('consignments', 'charged_weight', 'TEXT');
  await addColumnIfNotExists('consignments', 'length', 'TEXT');
  await addColumnIfNotExists('consignments', 'width', 'TEXT');
  await addColumnIfNotExists('consignments', 'height', 'TEXT');
  await addColumnIfNotExists('consignments', 'package_type', 'TEXT');
  await addColumnIfNotExists('consignments', 'no_of_pkgs_dimension', 'TEXT');
  await addColumnIfNotExists('consignments', 'total_cft', 'TEXT');
  await addColumnIfNotExists('consignments', 'description', 'TEXT');
  await addColumnIfNotExists('consignments', 'cft_cmt', 'TEXT');
  await addColumnIfNotExists('consignments', 'material_charges', 'TEXT');
  await addColumnIfNotExists('consignments', 'door_delivery', 'TEXT');
  await addColumnIfNotExists('consignments', 'from_code', 'TEXT');
  await addColumnIfNotExists('consignments', 'to_code', 'TEXT');
  await addColumnIfNotExists('consignments', 'unloading_party_mobile', 'TEXT');
  await addColumnIfNotExists('consignments', 'delivery_godown_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'pickup_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'consignor_mobile', 'TEXT');
  await addColumnIfNotExists('consignments', 'consignee_mobile', 'TEXT');
  await addColumnIfNotExists('consignments', 'po_date', 'TEXT');
  await addColumnIfNotExists('consignments', 'rate', 'TEXT');
  await addColumnIfNotExists('consignments', 'distance', 'TEXT');
  await addColumnIfNotExists('consignments', 'no_of_pkgs_dimension', 'TEXT');
  await addColumnIfNotExists('consignments', 'private_marks', 'TEXT');
  await addColumnIfNotExists('consignments', 'load_type', 'TEXT');
  await addColumnIfNotExists('consignments', 'aoc_amount', 'TEXT');
  await addColumnIfNotExists('consignments', 'eov_charges', 'TEXT');
  await addColumnIfNotExists('consignments', 'cover_charges', 'TEXT');
  await addColumnIfNotExists('consignments', 'pass_cc_charges', 'TEXT');
  await addColumnIfNotExists('consignments', 'enroute_charges', 'TEXT');
  await addColumnIfNotExists('consignments', 'statistical_charges', 'TEXT');
  await addColumnIfNotExists('consignments', 'billed_at', 'TEXT');
  await addColumnIfNotExists('consignments', 'billed_at_type', 'TEXT');
  await addColumnIfNotExists('consignments', 'gst_through', 'TEXT');
  await addColumnIfNotExists('consignments', 'amount_in_words', 'TEXT');
  await addColumnIfNotExists('consignments', 'insurance_status', 'TEXT');
  await addColumnIfNotExists('consignments', 'insurance_date', 'TEXT');
  await addColumnIfNotExists('consignments', 'third_party_name', 'TEXT');
  await addColumnIfNotExists('consignments', 'third_party_gst', 'TEXT');
  await addColumnIfNotExists('consignments', 'third_party_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'third_party_gstin', 'TEXT');
  await addColumnIfNotExists('consignments', 'bill_to_party', 'TEXT');

  await pool.query(`
    UPDATE consignments c
    SET branch_id = b.id
    FROM branches b
    WHERE c.branch_id IS NULL
      AND c.branch_code IS NOT NULL
      AND UPPER(TRIM(c.branch_code)) = UPPER(TRIM(b.branch_code))
  `);
  await pool.query(`
    UPDATE bill_book bill
    SET branch_id = b.id
    FROM branches b
    WHERE bill.branch_id IS NULL
      AND bill.branch_code IS NOT NULL
      AND UPPER(TRIM(bill.branch_code)) = UPPER(TRIM(b.branch_code))
  `);
  const activeDocumentSeries = await pool.query(
    `SELECT id, branch_id, series_type, prefix, start_number, end_number
     FROM document_series WHERE is_active = TRUE`
  );
  for (const series of activeDocumentSeries.rows) {
    const [sourceTable, sourceColumn] = documentSeriesSources[series.series_type];
    const pattern = `^${escapeRegex(series.prefix)}([0-9]+)$`;
    const used = await pool.query(
      `SELECT COALESCE(MAX((regexp_match(${sourceColumn}, $2))[1]::BIGINT), $3) AS last_used
       FROM ${sourceTable}
       WHERE branch_id = $1 AND ${sourceColumn} ~* $2
         AND (regexp_match(${sourceColumn}, $2))[1]::BIGINT BETWEEN $4 AND $5`,
      [series.branch_id, pattern, String(BigInt(series.start_number) - 1n),
        series.start_number, series.end_number]
    );
    await pool.query(
      `UPDATE document_series SET last_used_number = GREATEST(last_used_number, $1)
       WHERE id = $2`,
      [used.rows[0].last_used, series.id]
    );
  }
  await addColumnIfNotExists('consignments', 'basis_of_booking', 'TEXT');
  await addColumnIfNotExists('consignments', 'is_deleted', 'BOOLEAN DEFAULT FALSE');
  await addColumnIfNotExists('consignments', 'consignor_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'consignee_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'delivery_godown_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'pickup_address', 'TEXT');
  await addColumnIfNotExists('consignments', 'from_name', 'TEXT');
  await addColumnIfNotExists('consignments', 'to_name', 'TEXT');
  await addColumnIfNotExists('consignments', 'description', 'TEXT');
  await addColumnIfNotExists('consignments', 'private_marks', 'TEXT');
  await addColumnIfNotExists('consignments', 'method_of_packing', 'TEXT');
  await addColumnIfNotExists('consignments', 'basis_booking', 'TEXT');
  await pool.query(`
    ALTER TABLE consignments
      ALTER COLUMN consignor_address TYPE TEXT,
      ALTER COLUMN consignee_address TYPE TEXT,
      ALTER COLUMN third_party_address TYPE TEXT,
      ALTER COLUMN description TYPE TEXT,
      ALTER COLUMN private_marks TYPE TEXT,
      ALTER COLUMN delivery_godown_address TYPE TEXT,
      ALTER COLUMN pickup_address TYPE TEXT,
      ALTER COLUMN from_name TYPE TEXT,
      ALTER COLUMN to_name TYPE TEXT,
      ALTER COLUMN basis_of_booking TYPE TEXT USING basis_of_booking::text,
      ALTER COLUMN basis_booking TYPE TEXT USING basis_booking::text,
      ALTER COLUMN method_of_packing TYPE TEXT
  `);
  await addColumnIfNotExists('consignments', 'mr_party_name', 'TEXT');
  await addColumnIfNotExists('consignments', 'mr_active', 'BOOLEAN DEFAULT false');
  await addColumnIfNotExists('consignments', 'mr_amount', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('consignments', 'mr_payment_mode', 'TEXT');
  await addColumnIfNotExists('bill_book', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('bill_book', 'updated_at', 'TIMESTAMP DEFAULT NOW()');
  await addColumnIfNotExists('bill_book', 'payment_status', "TEXT DEFAULT 'Unpaid'");
  await addColumnIfNotExists('bill_book', 'bilty_id', 'INTEGER REFERENCES consignments(id) ON DELETE RESTRICT');
  await addColumnIfNotExists('bill_book', 'payment_received_date', 'DATE');
  await addColumnIfNotExists('bill_book', 'party_gst', 'TEXT');
  await addColumnIfNotExists('bill_book', 'party_address', 'TEXT');
  await addColumnIfNotExists('bill_book', 'from_name', 'TEXT');
  await addColumnIfNotExists('bill_book', 'to_name', 'TEXT');
  await addColumnIfNotExists('bill_book', 'consignor_name', 'TEXT');
  await addColumnIfNotExists('bill_book', 'consignee_name', 'TEXT');
  await addColumnIfNotExists('bill_book', 'vehicle_no', 'TEXT');
  await addColumnIfNotExists('bill_book', 'po_no', 'TEXT');
  await addColumnIfNotExists('bill_book', 'grand_total', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_book', 'advance_received', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_book', 'balance_due', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_book', 'net_balance', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_book', 'trip_subtotal', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_book', 'gst_percent', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_book', 'gst_amount', 'TEXT');
  await addColumnIfNotExists('bill_book', 'amount_in_words', 'TEXT');
  await addColumnIfNotExists('bill_book', 'payment_mode', 'TEXT');
  await addColumnIfNotExists('bill_book', 'payment_details', 'TEXT');
  await addColumnIfNotExists('bill_book', 'remarks', 'TEXT');
  await addColumnIfNotExists('bill_book', 'invoice_no', 'TEXT');
  await addColumnIfNotExists('bill_book', 'invoice_date', 'DATE');
  await addColumnIfNotExists('bill_book', 'branch_code', 'TEXT');
  await addColumnIfNotExists('bill_book', 'customer_id', 'INTEGER');
  await addColumnIfNotExists('bill_book', 'lr_nos', 'TEXT');
  await addColumnIfNotExists('bill_book', 'is_deleted', 'BOOLEAN NOT NULL DEFAULT FALSE');
  await addColumnIfNotExists('bill_book', 'deleted_at', 'TIMESTAMPTZ');
  await addColumnIfNotExists('ca_sheet_exports', 'snapshot', "JSONB NOT NULL DEFAULT '[]'::jsonb");
  await addColumnIfNotExists('bill_items', 'is_deleted', 'BOOLEAN NOT NULL DEFAULT FALSE');
  await addColumnIfNotExists('bill_items', 'deleted_at', 'TIMESTAMPTZ');
  await addColumnIfNotExists('bill_items', 'packages', 'INTEGER DEFAULT 0');
  await addColumnIfNotExists('bill_items', 'freight', 'NUMERIC DEFAULT 0');
  await addColumnIfNotExists('bill_items', 'trip_date', 'TEXT');
  await addColumnIfNotExists('party_ledger', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('expenses', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('claims', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('commissions', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('audit_logs', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('gate_passes', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('gadi_challans', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('pod_records', 'branch_id', 'INTEGER');
  await addColumnIfNotExists('freight_rates', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('materials', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('routes', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('rate_contracts', 'is_active', 'BOOLEAN DEFAULT TRUE');
  await addColumnIfNotExists('trips', 'status', "TEXT DEFAULT 'Planning'");
  await addColumnIfNotExists('manifests', 'status', "TEXT DEFAULT 'Created'");

  const varcharColumns = [
    ['bills', 'bill_to_name'], ['bills', 'bill_to_gstin'], ['bills', 'consignor_name'],
    ['bills', 'consignor_address'], ['bills', 'consignee_name'], ['bills', 'consignee_address'],
    ['bills', 'vehicle_no'], ['bills', 'remarks'], ['bill_book', 'bill_to_name'],
    ['bill_book', 'bill_to_gstin'], ['bill_book', 'party_name'], ['bill_book', 'party_gst'],
    ['bill_book', 'party_address'], ['bill_book', 'consignor_name'], ['bill_book', 'consignee_name'],
    ['bill_book', 'consignor_address'], ['bill_book', 'consignee_address'], ['bill_book', 'from_name'],
    ['bill_book', 'to_name'], ['bill_book', 'vehicle_no'], ['bill_book', 'remarks'],
    ['bill_items', 'from_name'], ['bill_items', 'to_name'], ['consignments', 'consignor_address'],
    ['consignments', 'consignee_address'], ['consignments', 'from_name'], ['consignments', 'to_name'],
    ['consignments', 'delivery_godown'], ['consignments', 'delivery_godown_address'],
    ['consignments', 'pickup_address'], ['consignments', 'description'], ['consignments', 'private_marks']
  ];
  for (const [table, column] of varcharColumns) {
    await widenColumnToText(table, column);
  }

  console.log('✅ All migrations completed');
}

// ==========================================
// AUTH MIDDLEWARE
// ==========================================
function sendLocalStorageModeResponse(req, res) {
  console.warn('DB missing - returning empty for:', req.path);

  if (req.path === '/api/consignments/next-number') {
    return res.json({ lr_no: '', fallback: true, branch_required: true });
  }
  if (req.path === '/api/document-series') {
    const type = String(req.query.type || '').toLowerCase() === 'bill' ? 'bill' : 'bilty';
    const prefix = type === 'bill' ? 'BTC/BILL/' : 'BTC-';
    return res.json({
      success: true,
      branch: String(req.query.branch || ''),
      type,
      prefix,
      lastUsed: 0,
      next: null,
      fallback: true
    });
  }
  if (req.path === '/api/next-lr') {
    return res.json({ lr_no: '', fallback: true, branch_required: true });
  }
  if (req.path === '/api/bills/last-serial') {
    return res.json({ lastSerial: 0, fallback: true });
  }
  if (req.path === '/api/bills/next-number') {
    return res.json({ bill_no: 'BTC/BILL/00001', fallback: true, branch_required: true });
  }
  if (req.path === '/api/next-bill') {
    return res.json({ bill_no: 'BTC/BILL/00001', fallback: true, branch_required: true });
  }
  if (req.path === '/api/gadi-challan/next-number') {
    return res.json({ challan_no: 'BTC/CH/00001', fallback: true });
  }
  if (req.path === '/api/next-challan') {
    return res.json({ challan_no: 'BTC/CH/00001', fallback: true });
  }
  if (req.path === '/api/gate-pass/next-number') {
    return res.json({ pass_no: 'BTC/GP/00001', fallback: true });
  }
  if (req.path === '/api/next-gatepass') {
    return res.json({ pass_no: 'BTC/GP/00001', fallback: true });
  }
  if (req.path === '/api/mr/next-number') {
    return res.json({ mr_no: 'BTC/MEMO/00001', fallback: true });
  }
  if (req.path === '/api/next-memo') {
    return res.json({ mr_no: 'BTC/MEMO/00001', fallback: true });
  }
  if (req.path === '/api/stock') {
    return res.json({
      data: [
        { document_type: 'bilty', name: BOOK_TYPES.bilty_book.name, total_stock: 100, used_count: 0, remaining_count: 100, low_stock_limit: 10 },
        { document_type: 'billing', name: BOOK_TYPES.bill_book.name, total_stock: 100, used_count: 0, remaining_count: 100, low_stock_limit: 10 },
        { document_type: 'mr', name: BOOK_TYPES.mr_book.name, total_stock: 50, used_count: 0, remaining_count: 50, low_stock_limit: 10 },
        { document_type: 'gadi_challan', name: BOOK_TYPES.challan_book.name, total_stock: 50, used_count: 0, remaining_count: 50, low_stock_limit: 10 }
      ]
    });
  }
  if (req.path === '/api/stock/history') return res.json({ data: [] });

  if (req.path === '/api/dashboard/stats') {
    const userRole = req.user?.role || 'operator';
    return res.json({
      success: true,
      today_lr: 0, month_lr: 0, total_lr: 0, pending_lr: 0, paid_lr: 0, total_bills: 0,
      pending_bills: 0, total_mr: 0, total_parties: 0, total_customers: 0, total_revenue: 0,
      pending_amount: 0, pending_pod: 0, active_drivers: 0, active_vehicles: 0,
      open_claims: 0, today_expenses: 0, total_branches: 0, today_revenue: 0,
      month_revenue: 0, todaysBooking: 0, monthlyBooking: 0, pendingAmount: 0,
      recentBilties: [], user_role: userRole, user_branch: req.user?.branch_code || null,
      is_admin: userRole === 'admin', message: 'Running in LocalStorage Mode'
    });
  }

  if (req.path === '/api/dashboard/recent') {
    return res.json({
      success: true, bilties: [], receipts: [], claims: [],
      data: [], message: 'Running in LocalStorage Mode'
    });
  }

  if (req.path === '/api/branch-payments/summary') {
    return res.json({
      success: true,
      data: [],
      balances: [],
      payments: [],
      summary: { total: 0, pending: 0, total_given: 0, total_received: 0, current_balance: 0 },
      branches: [],
      message: 'Running in LocalStorage Mode'
    });
  }

  return res.json({
    success: true,
    data: [],
    balances: [],
    payments: [],
    summary: { total: 0, pending: 0 },
    message: 'Running in LocalStorage Mode'
  });
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(authHeader.substring(7), process.env.JWT_SECRET);
    if (req.path === '/api/admin/branches/credentials' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admin can view branch credentials.' });
    }

    if (!databaseUrl) {
      if (req.method === 'GET') return sendLocalStorageModeResponse(req, res);
      if (/^\/api\/(consignments|bills|gadi-challan|gate-pass|mr|eway-bills)(\/|$)/.test(req.path)) {
        console.warn('Database unavailable; returning local-draft response for:', req.path);
        return res.json({ success: true, local: true, message: 'Save this record as a local draft.' });
      }
      if (req.method === 'POST' && req.path === '/api/branches/create' && req.user.role === 'admin') {
        console.warn('Database unavailable; returning local-draft response for:', req.path);
        return res.json({ success: true, local: true, message: 'Save this branch locally.' });
      }
      console.warn('Database-backed write rejected because DATABASE_URL is not configured:', req.path);
      return res.status(503).json({
        success: false,
        error: 'This change was not saved because the database is unavailable.',
        message: 'Running in LocalStorage Mode does not persist server-side changes.'
      });
    }
    if (req.user.role === 'branch' || req.user.role === 'branch_user') return branchAccessMiddleware(req, res, next);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function requireManualDeleteConfirmation(req, res, next) {
  if (req.headers['x-confirm-record-deletion'] !== 'true') {
    return res.status(428).json({
      error: 'Confirm this record deletion explicitly before retrying.'
    });
  }
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'manager'].includes(role)) {
    return res.status(403).json({ error: 'Only admins or authorized managers can delete records.' });
  }
  return next();
}

registerStationeryRoutes(app, { pool, authMiddleware });

async function getBranchPaymentsScope(req, res) {
  const role = String(req.user?.role || '').toLowerCase();
  const isBranchUser = role === 'branch' || role === 'branch_user';
  if (role !== 'admin' && role !== 'manager' && !isBranchUser) {
    res.status(403).json({ error: 'Only admins, managers, and branch staff can access the branch payment ledger.' });
    return null;
  }
  if (isBranchUser) {
    const branchId = Number(req.user?.branch_id);
    if (!Number.isSafeInteger(branchId) || branchId < 1) {
      res.status(403).json({ error: 'Your account is not assigned to a branch.' });
      return null;
    }
    return { branchId, isBranchUser: true };
  }
  if (req.query.branch_id === undefined && req.query.branch === undefined) {
    return { branchId: null, isBranchUser: false };
  }
  let branchId = Number(req.query.branch_id);
  if ((!Number.isSafeInteger(branchId) || branchId < 1) && req.query.branch) {
    branchId = await resolveAdminBranchId(req, res);
    if (branchId === undefined) return null;
  }
  if (!Number.isSafeInteger(branchId) || branchId < 1) {
    res.status(400).json({ error: 'Branch filter must be a valid branch ID.' });
    return null;
  }
  return { branchId, isBranchUser: false };
}

app.get('/api/admin/branch-payment-status', authMiddleware, async (req, res) => {
  if (String(req.user?.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({ error: 'Only admins can access branch payment status.' });
  }
  try {
    await ensureBranchPaymentsSchema();
    const result = await pool.query(
      `SELECT b.branch_name AS "branchName",
        COALESCE(NULLIF(BTRIM(b.branch_code), ''), b.id::TEXT) AS "branchId",
        COALESCE(SUM(CASE WHEN p.type = 'given' THEN p.amount ELSE 0 END), 0)::NUMERIC(14, 2) AS "totalSent",
        COALESCE(SUM(CASE WHEN p.type = 'received' THEN p.amount ELSE 0 END), 0)::NUMERIC(14, 2) AS "totalReceived",
        COALESCE(SUM(CASE WHEN p.type = 'given' THEN p.amount ELSE -p.amount END), 0)::NUMERIC(14, 2) AS "netBalance",
        CASE
          WHEN ABS(COALESCE(SUM(CASE WHEN p.type = 'given' THEN p.amount ELSE -p.amount END), 0)) <= 0.005
            THEN 'balanced'
          ELSE 'pending'
        END AS status
      FROM branches b
      JOIN branch_payments p ON p.branch_id = b.id
      WHERE COALESCE(p.is_deleted, FALSE) = FALSE
      GROUP BY b.id, b.branch_code, b.branch_name
      ORDER BY b.branch_name`
    );
    return res.json({ branches: result.rows });
  } catch (error) {
    console.error('GET /api/admin/branch-payment-status error:', error.message);
    return res.status(500).json({ error: 'Unable to load branch payment status.' });
  }
});

app.get('/api/branch-payments/summary', authMiddleware, async (req, res) => {
  const scope = await getBranchPaymentsScope(req, res);
  if (!scope) return;
  try {
    await ensureBranchPaymentsSchema();
    const params = scope.branchId === null ? [] : [scope.branchId];
    const branchFilter = scope.branchId === null ? '' : 'WHERE b.id = $1';
    const ledgerFilter = scope.branchId === null ? '' : 'WHERE branch_id = $1';
    const [branchesResult, totalsResult] = await Promise.all([
      pool.query(
        `SELECT b.id, b.branch_code, b.branch_name, b.is_active,
          COALESCE(l.total_given, 0) AS total_given,
          COALESCE(l.total_received, 0) AS total_received,
          COALESCE(l.current_balance, 0) AS current_balance,
          l.last_updated
        FROM branches b
        LEFT JOIN branch_ledger l ON l.branch_id = b.id
        ${branchFilter}
        ORDER BY b.branch_name`,
        params
      ),
      pool.query(
        `SELECT COALESCE(SUM(total_given), 0) AS total_given,
          COALESCE(SUM(total_received), 0) AS total_received,
          COALESCE(SUM(current_balance), 0) AS current_balance
        FROM branch_ledger ${ledgerFilter}`,
        params
      )
    ]);
    return res.json({
      success: true,
      summary: totalsResult.rows[0],
      branches: branchesResult.rows
    });
  } catch (error) {
    console.error('GET /api/branch-payments/summary error:', error.message);
    return res.status(500).json({ error: 'Unable to load branch payment balances.' });
  }
});

app.get('/api/branch-payments', authMiddleware, async (req, res) => {
  const scope = await getBranchPaymentsScope(req, res);
  if (!scope) return;
  try {
    await ensureBranchPaymentsSchema();
    const conditions = [];
    const params = [];
    if (scope.branchId !== null) {
      params.push(scope.branchId);
      conditions.push(`p.branch_id = $${params.length}`);
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      params.push(`%${req.query.search.trim().slice(0, 100)}%`);
      conditions.push(`b.branch_name ILIKE $${params.length}`);
    }
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isSafeInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 500) : 250;
    params.push(limit);
    const result = await pool.query(
      `SELECT p.id, p.branch_id, COALESCE(b.branch_name, p.branch_name) AS branch_name,
        TO_CHAR(p.payment_date, 'YYYY-MM-DD') AS date, p.amount, p.type,
        p.payment_mode, p.notes, p.created_by, p.created_at,
        SUM(CASE WHEN p.type = 'given' THEN p.amount ELSE -p.amount END)
        OVER (
          PARTITION BY p.branch_id
          ORDER BY p.payment_date ASC, p.created_at ASC, p.id ASC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS balance_after_transaction
      FROM branch_payments p
      LEFT JOIN branches b ON b.id = p.branch_id
      WHERE COALESCE(p.is_deleted, FALSE) = FALSE
      ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
      ORDER BY p.payment_date DESC, p.created_at DESC, p.id DESC
      LIMIT $${params.length}`,
      params
    );
    return res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error('GET /api/branch-payments error:', error.message);
    return res.status(500).json({ error: 'Unable to load branch payment transactions.' });
  }
});

app.post('/api/branch-payments', authMiddleware, async (req, res) => {
  const role = String(req.user?.role || '').toLowerCase();
  const isBranchUser = role === 'branch' || role === 'branch_user';
  if (role !== 'admin' && !isBranchUser) {
    return res.status(403).json({ error: 'Only admins and branch staff can create branch payment entries.' });
  }
  const type = String(req.body?.type || '').toLowerCase();
  if (!['given', 'received'].includes(type)) {
    return res.status(400).json({ error: 'Payment type must be given or received.' });
  }
  if (isBranchUser && type !== 'received') {
    return res.status(403).json({ error: 'Branch staff can only record payments returned to admin.' });
  }
  const amountText = String(req.body?.amount ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(amountText) || Number(amountText) <= 0 || Number(amountText) > 999999999999) {
    return res.status(400).json({ error: 'Enter a valid positive payment amount with up to two decimal places.' });
  }
  const date = String(req.body?.date || req.body?.payment_date || '').trim();
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : null;
  if (!parsedDate || Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) {
    return res.status(400).json({ error: 'Enter a valid payment date.' });
  }
  const paymentMode = String(req.body?.payment_mode || '').trim();
  if (!['Cash', 'UPI', 'Bank'].includes(paymentMode)) {
    return res.status(400).json({ error: 'Payment mode must be Cash, UPI, or Bank.' });
  }
  let branchId = isBranchUser ? Number(req.user.branch_id) : Number(req.body?.branch_id);
  if (!isBranchUser && !Number.isSafeInteger(branchId) && req.body?.branch) {
    branchId = await resolveAdminBranchId(req, res, req.body);
    if (branchId === undefined) return;
  }
  if (!Number.isSafeInteger(branchId) || branchId < 1) {
    return res.status(400).json({ error: 'Select a valid branch.' });
  }
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 1000) : '';
  const createdBy = String(req.user?.username || req.user?.full_name || 'user').slice(0, 120);
  try {
    await ensureBranchPaymentsSchema();
    const branchResult = await pool.query(
      `SELECT id, branch_name FROM branches WHERE id = $1 AND COALESCE(is_active, TRUE) = TRUE`,
      [branchId]
    );
    const branch = branchResult.rows[0];
    if (!branch) return res.status(404).json({ error: 'The selected branch is unavailable.' });
    const result = await pool.query(
      `INSERT INTO branch_payments (branch_id, branch_name, payment_date, amount, type, payment_mode, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, branch_id, branch_name, TO_CHAR(payment_date, 'YYYY-MM-DD') AS date, amount, type, payment_mode, notes, created_by, created_at`,
      [branch.id, branch.branch_name, date, amountText, type, paymentMode, notes, createdBy]
    );
    return res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('POST /api/branch-payments error:', error.message);
    return res.status(500).json({ error: 'Unable to save the branch payment entry.' });
  }
});

app.delete('/api/branch-payments/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  const client = await pool.connect();
  try {
    await ensureBranchPaymentsSchema();
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE branch_payments SET is_deleted = TRUE, deleted_at = NOW()
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE
       RETURNING id, branch_id`,
      [req.params.id]
    );
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Payment record not found.' });
    }
    const { branch_id: branchId } = result.rows[0];
    await client.query(
      `UPDATE branch_ledger SET
        total_given = COALESCE((SELECT SUM(amount) FROM branch_payments WHERE branch_id = $1 AND type = 'given' AND COALESCE(is_deleted, FALSE) = FALSE), 0),
        total_received = COALESCE((SELECT SUM(amount) FROM branch_payments WHERE branch_id = $1 AND type = 'received' AND COALESCE(is_deleted, FALSE) = FALSE), 0),
        current_balance = COALESCE((SELECT SUM(CASE WHEN type = 'given' THEN amount ELSE -amount END) FROM branch_payments WHERE branch_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE), 0),
        last_updated = NOW()
       WHERE branch_id = $1`,
      [branchId]
    );
    await client.query('COMMIT');
    return res.json({ success: true, id: result.rows[0].id });
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError) => console.error('Branch payment delete rollback failed:', rollbackError.message));
    console.error('DELETE /api/branch-payments error:', error.message);
    return res.status(500).json({ error: 'Unable to archive the branch payment record.' });
  } finally {
    client.release();
  }
});

async function logAudit(action, module, recordId, details, performedBy, branchId = null) {
  try {
    await pool.query(`INSERT INTO audit_logs (action, module, record_id, details, performed_by, branch_id) VALUES ($1,$2,$3,$4,$5,$6)`, [action, module, recordId, details, performedBy, branchId]);
  } catch (e) { console.error('Audit error:', e.message); }
}

// ==========================================
// ROOT & AUTH
// ==========================================
app.get('/', (req, res) => {
  res.json({ status: 'OK', message: 'Bharat Transport TMS v6.0' });
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, email, employeeId, password } = req.body;
    const loginUsername = username || email || employeeId;
    if (!loginUsername || !password) return res.status(400).json({ error: 'Username and password are required' });
    const recoveryUser = process.env.RECOVERY_USER;
    const recoveryPass = process.env.RECOVERY_PASS;
    if (
      recoveryUser &&
      recoveryPass &&
      typeof loginUsername === 'string' &&
      typeof password === 'string' &&
      loginUsername.length === recoveryUser.length &&
      password.length === recoveryPass.length &&
      crypto.timingSafeEqual(Buffer.from(loginUsername), Buffer.from(recoveryUser)) &&
      crypto.timingSafeEqual(Buffer.from(password), Buffer.from(recoveryPass))
    ) {
      if (!process.env.JWT_SECRET) {
        return res.status(503).json({ error: 'Recovery login is unavailable because JWT_SECRET is not configured.' });
      }
      const recoveryAccount = {
        id: 'recovery-admin',
        username: recoveryUser,
        role: 'admin'
      };
      const token = jwt.sign(recoveryAccount, process.env.JWT_SECRET, { expiresIn: '1d' });
      return res.json({ success: true, token, user: recoveryAccount });
    }
    const result = await pool.query(
      `SELECT u.*, b.branch_code, b.branch_name, b.url_slug AS branch_slug
       FROM users u LEFT JOIN branches b ON u.branch_id = b.id
       WHERE COALESCE(u.is_deleted, FALSE) = FALSE
         AND (LOWER(u.username) = LOWER($1) OR LOWER(COALESCE(u.email, '')) = LOWER($1))
       LIMIT 1`,
      [loginUsername]
    );
    if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid credentials' });
    const user = result.rows[0];
    if (user.is_active === false) return res.status(403).json({ error: 'This account is inactive' });
    let valid = false;
    if (user.password && user.password.startsWith('$2')) {
      valid = await bcrypt.compare(password, user.password);
    } else {
      valid = (password === user.password);
    }
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
    if (!user.password.startsWith('$2')) {
      const hashedPassword = await bcrypt.hash(password, 10);
      await pool.query('UPDATE users SET password = $1 WHERE id = $2', [hashedPassword, user.id]);
    }
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role || 'operator', branch_id: user.branch_id, branch_code: user.branch_code, branch_slug: user.branch_slug },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );
    res.json({ success: true, token, user: { id: user.id, username: user.username, role: user.role || 'operator', branch_id: user.branch_id, branch_code: user.branch_code, branch_name: user.branch_name, branch_slug: user.branch_slug } });
  } catch (err) {
    console.error('POST /api/auth/login database request failed:', err.message);
    res.status(503).json({ error: 'Login is temporarily unavailable because the database cannot be reached.' });
  }
});

// ==========================================
// DASHBOARD STATS (ROLE BASED FIXED)
// ==========================================
app.get('/api/dashboard/stats', authMiddleware, async (req, res) => {
  try {
    if (req.query.group_by === 'branch_code') {
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can view branch comparisons.' });
      const result = await pool.query(`
        SELECT b.id, b.branch_code, b.branch_name, b.city,
          (SELECT COUNT(*) FROM consignments c WHERE (c.branch_id = b.id OR (c.branch_id IS NULL AND UPPER(TRIM(c.branch_code)) = UPPER(TRIM(b.branch_code)))) AND c.lr_date = CURRENT_DATE AND COALESCE(c.is_deleted, FALSE) = FALSE) AS bilties_today,
          (SELECT COUNT(*) FROM bill_book bill WHERE (bill.branch_id = b.id OR (bill.branch_id IS NULL AND UPPER(TRIM(bill.branch_code)) = UPPER(TRIM(b.branch_code)))) AND bill.bill_date = CURRENT_DATE AND COALESCE(bill.is_deleted, FALSE) = FALSE) AS bills_today,
          (SELECT COALESCE(SUM(c.commission_amount), 0) FROM commissions c WHERE c.branch_id = b.id) AS commission
        FROM branches b WHERE COALESCE(b.is_active, TRUE) = TRUE ORDER BY b.branch_name
      `);
      return res.json({ success: true, data: result.rows });
    }

    const today = new Date().toISOString().split('T')[0];
    const thisMonth = today.substring(0, 7);
    const userRole = req.user?.role || 'operator';
    const userBranchId = req.user?.branch_id ? parseInt(req.user.branch_id, 10) : null;
    const userBranchCode = req.user?.branch_code || null;
    const isAdmin = userRole === 'admin';

    if (!isAdmin && (!Number.isSafeInteger(userBranchId) || userBranchId <= 0)) {
      return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    }

    let effectiveBranchId = userBranchId;
    let effectiveBranchCode = userBranchCode;

    if (isAdmin) {
      const selectedBranchId = String(req.query.branch_id || '').trim();
      const selectedBranchSlug = String(req.query.branch || '').trim();
      if (selectedBranchId && selectedBranchId.toLowerCase() !== 'all') {
        const parsed = Number(selectedBranchId);
        if (Number.isSafeInteger(parsed) && parsed > 0) {
          effectiveBranchId = parsed;
          effectiveBranchCode = null;
        } else {
          return res.status(400).json({ error: 'The selected branch ID is invalid.' });
        }
      } else if (selectedBranchSlug && selectedBranchSlug.toLowerCase() !== 'global') {
        const branchResult = await pool.query(
          `SELECT id FROM branches
           WHERE COALESCE(is_active, TRUE) = TRUE
             AND (LOWER(COALESCE(url_slug, '')) = LOWER($1)
               OR LOWER(COALESCE(branch_code, '')) = LOWER($1))
           LIMIT 1`,
          [selectedBranchSlug]
        );
        if (!branchResult.rows[0]) return res.status(404).json({ error: 'The selected branch was not found.' });
        effectiveBranchId = Number(branchResult.rows[0].id);
        effectiveBranchCode = null;
      } else {
        effectiveBranchId = null;
        effectiveBranchCode = null;
      }
    }

    const statsBranch = { branchId: effectiveBranchId || null, branchCode: effectiveBranchCode || null };
    const runStat = (sql, baseParams = []) => {
      const cond = buildBranchCondition(statsBranch, baseParams.length + 1);
      const finalSql = sql
        .replace('{AND_BRANCH}', cond.sql ? `AND ${cond.sql}` : '')
        .replace('{WHERE_BRANCH}', cond.sql ? `WHERE ${cond.sql}` : '')
        .replace('{WHERE_OR_AND}', cond.sql ? 'AND' : 'WHERE');
      return pool.query(finalSql, [...baseParams, ...cond.params]);
    };

    const globalMasterCount = (table, condition) => {
      const branchOwnedTables = ['customers', 'drivers', 'vehicles'];
      if (branchOwnedTables.includes(table) && effectiveBranchId) {
        return pool.query(
          `SELECT COUNT(*) as count FROM ${table} ${condition} AND COALESCE(is_deleted, FALSE) = FALSE AND branch_id = $1`,
          [effectiveBranchId]
        );
      }
      if (!isAdmin) return Promise.resolve({ rows: [{ count: 0 }] });
      return pool.query(`SELECT COUNT(*) as count FROM ${table} ${condition} AND COALESCE(is_deleted, FALSE) = FALSE`);
    };

    const queries = [
      runStat(`SELECT COUNT(*) as count FROM consignments WHERE lr_date = $1 {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`, [today]),
      runStat(`SELECT COUNT(*) as count FROM consignments WHERE to_char(lr_date, 'YYYY-MM') = $1 {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`, [thisMonth]),
      runStat(`SELECT COUNT(*) as count FROM consignments WHERE 1=1 {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`),
      runStat(`SELECT COUNT(*) as count FROM consignments WHERE status IN ('Booked','In-Transit') {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`),
      runStat(`SELECT COUNT(*) as count FROM consignments WHERE COALESCE(payment_status, 'Unpaid') = 'Paid' {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`),
      runStat(`SELECT COUNT(*) as count FROM bill_book {WHERE_BRANCH} {WHERE_OR_AND} COALESCE(is_deleted, FALSE) = FALSE`),
      runStat(`SELECT COUNT(*) as count FROM bill_book {WHERE_BRANCH} {WHERE_OR_AND} COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(payment_status, 'Unpaid') = 'Unpaid'`),
      runStat(`SELECT COUNT(*) as count FROM money_receipts {WHERE_BRANCH} {WHERE_OR_AND} COALESCE(is_deleted, FALSE) = FALSE`),
      globalMasterCount('parties', 'WHERE COALESCE(is_active, TRUE) = TRUE'),
      globalMasterCount('customers', 'WHERE COALESCE(is_active, TRUE) = TRUE'),
      runStat(`SELECT COALESCE(SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)), 0) as total FROM consignments WHERE COALESCE(payment_status, 'Unpaid') = 'Paid' {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`),
      runStat(`SELECT COALESCE(SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)), 0) as total FROM consignments WHERE COALESCE(payment_status, 'Unpaid') = 'Unpaid' {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`),
      runStat(`SELECT COUNT(*) as count FROM pod_records WHERE COALESCE(status, 'Pending') = 'Pending' {AND_BRANCH}`),
      globalMasterCount('drivers', "WHERE COALESCE(status, 'Active') = 'Active'"),
      globalMasterCount('vehicles', "WHERE COALESCE(status, 'Active') = 'Active'"),
      runStat(`SELECT COUNT(*) as count FROM claims WHERE COALESCE(status, 'Open') = 'Open' {AND_BRANCH}`),
      runStat(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE expense_date >= $1 {AND_BRANCH}`, [today]),
      globalMasterCount('branches', 'WHERE COALESCE(is_active, TRUE) = TRUE'),
      runStat(`SELECT COALESCE(SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)), 0) as total FROM consignments WHERE lr_date = $1 AND COALESCE(payment_status, 'Unpaid') = 'Paid' {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`, [today]),
      runStat(`SELECT COALESCE(SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)), 0) as total FROM consignments WHERE to_char(lr_date, 'YYYY-MM') = $1 AND COALESCE(payment_status, 'Unpaid') = 'Paid' {AND_BRANCH} AND COALESCE(is_deleted, FALSE) = FALSE`, [thisMonth]),
      runStat(`SELECT COUNT(*) as count FROM gadi_challans {WHERE_BRANCH} {WHERE_OR_AND} COALESCE(is_deleted, FALSE) = FALSE`)
    ];

    const results = await Promise.all(queries.map((query, index) => query.catch((error) => {
      console.error(`Dashboard stats query ${index + 1} failed:`, error.message);
      return { rows: [{ count: 0, total: 0 }] };
    })));
    const get = (idx, field = 'count') => {
      const row = results[idx]?.rows?.[0];
      if (!row) return 0;
      return field === 'count' ? parseInt(row.count || 0) : parseFloat(row.total || 0);
    };

    res.json({
      success: true,
      today_lr: get(0), month_lr: get(1), total_lr: get(2), pending_lr: get(3), paid_lr: get(4), total_bills: get(5),
      pending_bills: get(6), total_mr: get(7), total_parties: get(8), total_customers: get(9), total_revenue: get(10, 'total'),
      pending_amount: get(11, 'total'), pending_pod: get(12), active_drivers: get(13), active_vehicles: get(14),
      open_claims: get(15), today_expenses: get(16, 'total'), total_branches: get(17), today_revenue: get(18, 'total'),
      month_revenue: get(19, 'total'), total_gadi_challan: get(20), user_role: userRole, user_branch: userBranchCode, is_admin: isAdmin
    });
  } catch (err) {
    console.error('Dashboard stats error:', err);
    res.status(500).json({
      success: false,
      unavailable: true,
      error: 'Dashboard statistics are temporarily unavailable because the database could not be queried.',
      details: err.message,
      code: err.code || null
    });
  }
});

function safeUserBranchId(req) {
  const parsed = Number.parseInt(req.user?.branch_id, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

const ALL_BRANCH_VALUES = new Set(['', 'all', 'all branches', 'all_branches', 'undefined', 'null']);
async function resolveDashboardBranch(req, res) {
  const isAdmin = (req.user?.role || 'operator') === 'admin';
  const toId = (value) => {
    const parsed = parseInt(value, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 && String(parsed) === String(value).trim() ? parsed : null;
  };
  if (!isAdmin) {
    const branchId = toId(req.user?.branch_id);
    if (!branchId) return { forbidden: true };
    return { branchId, branchCode: req.user?.branch_code ? String(req.user.branch_code).trim() : null };
  }
  const branchId = await resolveAdminBranchId(req, res);
  if (branchId === undefined) return null;
  return { branchId, branchCode: null };
}

function buildBranchCondition({ branchId }, startIndex = 1) {
  if (!branchId) return { sql: '', params: [] };
  return { sql: `branch_id = $${startIndex}`, params: [branchId] };
}

function canonicalBranchCode(value) {
  const code = String(value || '').trim();
  const aliases = { PUN: 'PUNE', MUM: 'MUMBAI', DEL: 'DLH', AHM: 'AHMD' };
  return aliases[code.toUpperCase()] || code;
}

function branchCodeAliases(value) {
  const code = canonicalBranchCode(value).toUpperCase();
  const aliases = {
    PUNE: ['PUN', 'PUNE'],
    MUMBAI: ['MUM', 'MUMBAI'],
    DLH: ['DEL', 'DLH'],
    AHMD: ['AHM', 'AHMD']
  };
  return aliases[code] || [code];
}

function buildConsignmentBranchCondition(branchId, branchCode, startIndex = 1) {
  if (!branchId) return { sql: '', params: [] };
  return {
    sql: `(branch_id = $${startIndex} OR (branch_id IS NULL AND UPPER(TRIM(COALESCE(branch_code, ''))) = ANY($${startIndex + 1}::TEXT[])))`,
    params: [branchId, branchCodeAliases(branchCode)]
  };
}

async function resolveAdminBranchId(req, res, source = req.query) {
  const selected = canonicalBranchCode(
    req.headers['x-branch-slug'] || source?.branch_id || source?.branch || source?.branch_code || ''
  );
  if (!selected || ALL_BRANCH_VALUES.has(selected.toLowerCase()) || selected.toLowerCase() === 'global') return null;
  const result = await pool.query(
    `SELECT id FROM branches
     WHERE (id::TEXT = $1 OR LOWER(COALESCE(url_slug, '')) = LOWER($1)
       OR LOWER(COALESCE(branch_code, '')) = LOWER($1))
       AND COALESCE(is_active, TRUE) = TRUE
     LIMIT 1`,
    [selected]
  );
  if (!result.rows[0]) {
    res.status(404).json({ error: 'The selected branch was not found.' });
    return undefined;
  }
  return Number(result.rows[0].id);
}

async function resolveRequestBranchId(req, res, source = req.query) {
  if (req.user?.role === 'admin') return resolveAdminBranchId(req, res, source);
  const branchId = safeUserBranchId(req);
  if (!branchId) {
    res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    return undefined;
  }
  return branchId;
}

app.get('/api/dashboard/pending-amount', authMiddleware, async (req, res) => {
  try {
    const scope = await resolveDashboardBranch(req, res);
    if (!scope) return;
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branch = buildBranchCondition(scope);
    const result = await pool.query(
      `SELECT id, lr_no, lr_date, invoice_no, consignor_name, consignee_name, grand_total, branch_code
       FROM consignments
       WHERE COALESCE(payment_status, 'Unpaid') = 'Unpaid'
         AND COALESCE(is_deleted, FALSE) = FALSE
         ${branch.sql ? `AND ${branch.sql}` : ''}
       ORDER BY lr_date DESC NULLS LAST, id DESC
       LIMIT 100`,
      branch.params
    );
    return res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error('GET /api/dashboard/pending-amount error:', error.message);
    return res.status(503).json({ error: 'Pending amounts are temporarily unavailable.' });
  }
});

app.get('/api/dashboard/monthly-stats', authMiddleware, async (req, res) => {
  try {
    const scope = await resolveDashboardBranch(req, res);
    if (!scope) return;
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branch = buildBranchCondition(scope);
    const branchFilter = branch.sql ? `AND ${branch.sql}` : '';
    const monthlyQuery = (table, dateColumn) => pool.query(
      `WITH months AS (
         SELECT generate_series(
           date_trunc('month', CURRENT_DATE) - INTERVAL '11 months',
           date_trunc('month', CURRENT_DATE),
           INTERVAL '1 month'
         ) AS month_start
       ), totals AS (
         SELECT date_trunc('month', ${dateColumn}) AS month_start, COUNT(*)::int AS count
         FROM ${table}
         WHERE ${dateColumn} >= date_trunc('month', CURRENT_DATE) - INTERVAL '11 months'
           AND COALESCE(is_deleted, FALSE) = FALSE
           ${branchFilter}
         GROUP BY 1
       )
       SELECT TO_CHAR(months.month_start, 'Mon') AS month,
         EXTRACT(YEAR FROM months.month_start)::int AS year,
         TO_CHAR(months.month_start, 'YYYY-MM') AS period,
         COALESCE(totals.count, 0)::int AS count
       FROM months
       LEFT JOIN totals ON totals.month_start = months.month_start
       ORDER BY months.month_start`,
      branch.params
    );
    const [billResult, biltyResult] = await Promise.all([
      monthlyQuery('bill_book', 'created_at'),
      monthlyQuery('consignments', 'created_at')
    ]);
    return res.json({ success: true, bills: billResult.rows, bilties: biltyResult.rows });
  } catch (error) {
    console.error('GET /api/dashboard/monthly-stats error:', error.message);
    return res.status(503).json({ error: 'Monthly dashboard statistics are temporarily unavailable.' });
  }
});

app.patch('/api/dashboard/pending-amount/:id', authMiddleware, async (req, res) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'manager'].includes(role)) {
    return res.status(403).json({ error: 'Only admins and managers can clear pending amounts.' });
  }
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid pending amount entry.' });

  try {
    const scope = await resolveDashboardBranch(req, res);
    if (!scope) return;
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branch = buildBranchCondition(scope, 2);
    const result = await pool.query(
      `UPDATE consignments
       SET payment_status = 'Cleared', updated_at = NOW(), cleared_at = NOW(), cleared_by = '${(req.user?.username || 'user').replace(/'/g, "''")}'
       WHERE id = $1
         AND COALESCE(payment_status, 'Unpaid') = 'Unpaid'
         AND COALESCE(is_deleted, FALSE) = FALSE
         ${branch.sql ? `AND ${branch.sql}` : ''}
       RETURNING id, lr_no, grand_total, branch_id`,
      [id, ...branch.params]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Pending amount entry not found.' });
    await logAudit(
      'CLEAR',
      'consignments',
      id,
      `Cleared pending amount for ${result.rows[0].lr_no || 'consignment'}`,
      req.user.username || 'user',
      result.rows[0].branch_id
    );
    return res.json({
      success: true,
      message: 'Pending amount cleared successfully.',
      biltyId: result.rows[0].lr_no,
      amount: Number(result.rows[0].grand_total) || 0,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('PATCH /api/dashboard/pending-amount/:id error:', error.message);
    return res.status(503).json({ error: 'Unable to clear this pending amount.' });
  }
});
// STEP 2 - Cleared Amount List
app.get('/api/dashboard/cleared-amount', authMiddleware, async (req, res) => {
  try {
    let query = `SELECT id, lr_no, lr_date, invoice_no, branch_id, branch_code, consignor_name, consignee_name, grand_total, payment_status, cleared_at, cleared_by FROM consignments WHERE (payment_status = 'Paid' OR payment_status = 'Cleared' OR cleared_at IS NOT NULL) AND COALESCE(is_deleted, FALSE) = FALSE`;
    const params = [];
    if (req.user.role === 'branch' || req.user.role === 'branch_user') {
      params.push(req.user.branch_id);
      query += ` AND branch_id = $${params.length}`;
    }
    query += ` ORDER BY cleared_at DESC NULLS LAST, id DESC LIMIT 100`;
    const result = await pool.query(query, params);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error('GET /api/dashboard/cleared-amount error:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});
app.get('/api/dashboard/recent', authMiddleware, async (req, res) => {
  try {
    const scope = await resolveDashboardBranch(req, res);
    if (!scope) return;
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branch = buildBranchCondition(scope);
    const where = (...conditions) => {
      const all = [branch.sql, ...conditions].filter(Boolean);
      return all.length ? `WHERE ${all.join(' AND ')}` : '';
    };
    const [recentBilties, recentMR, recentClaims] = await Promise.all([
      pool.query(`SELECT lr_no, lr_date, consignor_name, consignee_name, grand_total, status, COALESCE(payment_status, 'Unpaid') AS payment_status, created_at FROM consignments ${where('COALESCE(is_deleted, FALSE) = FALSE')} ORDER BY created_at DESC NULLS LAST, id DESC LIMIT 5`, branch.params),
      pool.query(`SELECT mr_no, mr_date, party_name, amount, payment_mode, created_at FROM money_receipts ${where('COALESCE(is_deleted, FALSE) = FALSE')} ORDER BY created_at DESC NULLS LAST LIMIT 5`, branch.params),
      pool.query(`SELECT lr_no, claim_type, claim_amount, COALESCE(status, 'Open') AS status, created_at FROM claims ${where()} ORDER BY created_at DESC NULLS LAST LIMIT 3`, branch.params)
    ]);
    res.json({
      success: true,
      bilties: recentBilties.rows,
      receipts: recentMR.rows,
      claims: recentClaims.rows
    });
  } catch (err) {
    console.error('Dashboard recent error:', err.message);
    res.status(503).json({
      success: false,
      error: 'Recent dashboard data is temporarily unavailable because the database could not be queried.',
      details: err.message,
      code: err.code || null
    });
  }
});

app.get('/api/dashboard/top-parties', authMiddleware, async (req, res) => {
  try {
    const scope = await resolveDashboardBranch(req, res);
    if (!scope) return;
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branch = buildBranchCondition(scope);
    const conditions = [branch.sql, 'COALESCE(is_deleted, FALSE) = FALSE', 'consignor_name IS NOT NULL'].filter(Boolean);
    const result = await pool.query(
      `SELECT consignor_name, consignor_code, COUNT(*) AS total_bilties,
        COALESCE(SUM(CASE WHEN grand_total::text ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN grand_total::text::NUMERIC ELSE 0 END), 0) AS total_revenue
      FROM consignments
      WHERE ${conditions.join(' AND ')}
      GROUP BY consignor_name, consignor_code
      ORDER BY total_revenue DESC NULLS LAST
      LIMIT 5`,
      branch.params
    );
    res.json({ success: true, data: result?.rows || [] });
  } catch (err) {
    console.error('Dashboard top parties error:', err.message);
    res.status(503).json({
      success: false,
      error: 'Top party statistics are temporarily unavailable because the database could not be queried.',
      details: err.message,
      code: err.code || null
    });
  }
});

// ==========================================
// BRANCH MANAGEMENT
// ==========================================
function noCacheHeaders(req, res, next) {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
    'Surrogate-Control': 'no-store'
  });
  next();
}

app.use('/api/branches', noCacheHeaders);
app.get('/api/branches', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can view branches.' });
    const activeBranchFilter = req.query.includeInactive === 'true'
      ? 'WHERE COALESCE(is_deleted, FALSE) = FALSE'
      : 'WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(is_active, TRUE) = TRUE';
    const result = await pool.query(
      `SELECT id, branch_code, branch_name, address, city, state, pincode, phone, email, gst_no, pan_no, manager_name, manager_phone, incharge_name, incharge_username, url_slug, COALESCE(branch_login_enabled, TRUE) AS branch_login_enabled, login_credentials->>'username' AS branch_login_username, is_active, status, created_at FROM branches ${activeBranchFilter} ORDER BY branch_name`
    );
    res.json({
      data: result.rows.length ? result.rows : defaultBranches.map((branch) => ({
        branch_code: branch.code,
        branch_name: branch.name,
        city: branch.name,
        branch_login_username: branch.username,
        url_slug: branch.slug,
        branch_login_enabled: true,
        is_active: true,
        status: 'active',
        local: true
      }))
    });
  } catch (err) { console.error('GET /api/branches error:', err.message); res.status(503).json({ error: 'Branches are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.get('/api/admin/branches/credentials', noCacheHeaders, authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can view branch credentials.' });
  try {
    const result = await pool.query(
      `SELECT id AS "_id", branch_name AS "branchName", branch_code AS "branchCode",
              url_slug AS "branchSlug",
              login_credentials->>'username' AS "branchUsername",
              COALESCE(branch_visible_password, '') AS "visiblePassword",
              city, COALESCE(is_active, TRUE) AS "isActive",
              COALESCE(branch_login_enabled, TRUE) AS "branchLoginEnabled",
              incharge_name AS incharge,
              '/branch-login/' || COALESCE(NULLIF(url_slug, ''), '') AS "loginUrl"
       FROM branches
       WHERE COALESCE(is_deleted, FALSE) = FALSE
       ORDER BY branch_name`
    );
    res.json({ data: result.rows });
  } catch (err) {
    console.error('GET /api/admin/branches/credentials error:', err.message);
    res.status(503).json({ error: 'Branch credentials are temporarily unavailable.' });
  }
});

app.get('/api/branches/public', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, branch_code, branch_name, city, state, url_slug
       FROM branches
       WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(is_active, TRUE) = TRUE
       ORDER BY branch_name`
    );
    res.json({
      data: result.rows.length ? result.rows : defaultBranches.map((branch) => ({
        branch_code: branch.code,
        branch_name: branch.name,
        city: branch.name,
        branch_login_username: branch.username,
        url_slug: branch.slug,
        local: true
      }))
    });
  } catch (err) {
    console.error('GET /api/branches/public error:', err.message);
    res.status(503).json({ error: 'Branches are temporarily unavailable.' });
  }
});

app.get('/api/branches/slug/:slug', async (req, res) => {
  try {
    const { slug } = req.params;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return res.status(400).json({ error: 'Invalid branch URL.' });
    const result = await pool.query(
      `SELECT id, branch_code, branch_name, city, state, COALESCE(NULLIF(url_slug, ''), $1) AS url_slug, COALESCE(is_active, TRUE) AS is_active
       FROM branches
      WHERE COALESCE(is_deleted, FALSE) = FALSE
        AND (
          COALESCE(NULLIF(url_slug, ''), trim(both '-' from lower(regexp_replace(trim(branch_name), '[^a-zA-Z0-9]+', '-', 'g')))) = $1
          OR trim(both '-' from lower(regexp_replace(trim(city), '[^a-zA-Z0-9]+', '-', 'g'))) = $1
          OR trim(both '-' from lower(regexp_replace(trim(branch_code), '[^a-zA-Z0-9]+', '-', 'g'))) = $1
        )
       ORDER BY CASE WHEN lower(COALESCE(url_slug, '')) = $1 THEN 0 ELSE 1 END
       LIMIT 1`,
      [slug]
    );
    const branch = result.rows[0];
    if (!branch) return res.status(404).json({ error: 'Branch not found.' });
    if (!branch.is_active) return res.status(403).json({ error: 'Branch is inactive.' });
    res.json({ success: true, branch: { id: branch.id, branch_code: branch.branch_code, branch_name: branch.branch_name, city: branch.city, state: branch.state, url_slug: branch.url_slug } });
  } catch (err) {
    console.error('Branch lookup failed:', err);
    return res.status(500).json({ error: 'Unable to load branch.' });
  }
});

app.post('/api/branches', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can create branches.' });
    const {
      branch_name, branch_code: requestedBranchCode, city, state, address, phone, email,
      url_slug: requestedSlug, username, password, branch_login_enabled: loginEnabled = true
    } = req.body || {};
    if (typeof branch_name !== 'string' || !branch_name.trim()) {
      return res.status(400).json({ error: 'Branch name is required.' });
    }
    const branchName = branch_name.trim();
    const slug = typeof requestedSlug === 'string' && requestedSlug.trim()
      ? requestedSlug.trim().toLowerCase()
      : generateSlug(branchName);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      return res.status(400).json({ error: 'Branch slug may contain lowercase letters, numbers, and single hyphens.' });
    }
    if (!slug) return res.status(400).json({ error: 'Branch name must include letters or numbers.' });
    if (typeof loginEnabled !== 'boolean') {
      return res.status(400).json({ error: 'Branch login enabled must be true or false.' });
    }
    if (loginEnabled && (
      typeof username !== 'string' || !username.trim() ||
      typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72
    )) {
      return res.status(400).json({ error: 'Set a username and a password between 12 and 72 bytes, or disable branch login.' });
    }
    const normalizedUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const normalizedPassword = typeof password === 'string' ? password.trim() : '';
    if (loginEnabled && normalizedPassword.length < 12) {
      return res.status(400).json({ error: 'Password must be at least 12 characters after trimming.' });
    }
    const branchCode = typeof requestedBranchCode === 'string' && requestedBranchCode.trim()
      ? requestedBranchCode.trim().toUpperCase()
      : slug.toUpperCase().replace(/-/g, '').slice(0, 6);
    const duplicate = await pool.query(
      'SELECT id FROM branches WHERE url_slug = $1 OR branch_code = $2',
      [slug, branchCode]
    );
    if (duplicate.rows.length) return res.status(409).json({ error: 'A branch with this name or code already exists.' });
    const credentials = loginEnabled
      ? JSON.stringify({
        username: normalizedUsername,
        password: await bcrypt.hash(normalizedPassword, 12)
      })
      : null;
    const result = await pool.query(
      `INSERT INTO branches (branch_code, branch_name, city, state, address, phone, email, url_slug, is_active, branch_login_enabled, login_credentials, branch_visible_password, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $10::jsonb, $11, 'active')
       RETURNING id, branch_code, branch_name, city, state, address, phone, email, url_slug, is_active, branch_login_enabled, login_credentials->>'username' AS branch_login_username, status`,
      [branchCode, branchName, city || '', state || '', address || '', phone || '', email || '', slug, loginEnabled, credentials, loginEnabled ? normalizedPassword : '']
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/branches/:id', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can update branches.' });
    const id = req.params.id; const data = { ...req.body }; delete data.id; delete data.created_at;
    const requestedUsername = data.username ?? data.branchUsername;
    const requestedPassword = data.password ?? data.newPassword;
    if (data.branchSlug !== undefined && data.url_slug === undefined) data.url_slug = data.branchSlug;
    if (data.branchLoginEnabled !== undefined && data.branch_login_enabled === undefined) data.branch_login_enabled = data.branchLoginEnabled;
    if (data.isActive !== undefined && data.is_active === undefined) data.is_active = data.isActive;
    delete data.username;
    delete data.password;
    delete data.branchUsername;
    delete data.newPassword;
    delete data.branchSlug;
    delete data.branchLoginEnabled;
    delete data.isActive;
    if ('login_credentials' in data || 'incharge_username' in data || 'incharge_password' in data || 'branch_visible_password' in data) {
      return res.status(400).json({ error: 'Use the branch login setup endpoint to change login credentials.' });
    }
    const allowedFields = new Set(['branch_name', 'city', 'state', 'address', 'phone', 'email', 'incharge_name', 'is_active', 'url_slug', 'branch_login_enabled']);
    if (Object.keys(data).some((key) => !allowedFields.has(key))) return res.status(400).json({ error: 'Unsupported branch field.' });
    if (requestedPassword !== undefined && (
      typeof requestedPassword !== 'string' ||
      requestedPassword.length < 12 ||
      Buffer.byteLength(requestedPassword, 'utf8') > 72
    )) {
      return res.status(400).json({ error: 'Password must be between 12 and 72 bytes.' });
    }
    if (requestedUsername !== undefined && (
      typeof requestedUsername !== 'string' || !requestedUsername.trim() || requestedUsername.trim().length > 100
    )) {
      return res.status(400).json({ error: 'Username must be between 1 and 100 characters.' });
    }
    const normalizedUsername = typeof requestedUsername === 'string' ? requestedUsername.trim().toLowerCase() : undefined;
    const normalizedPassword = typeof requestedPassword === 'string' ? requestedPassword.trim() : undefined;
    if (requestedPassword !== undefined && normalizedPassword.length < 12) {
      return res.status(400).json({ error: 'Password must be at least 12 characters.' });
    }
    if (requestedUsername !== undefined && requestedPassword === undefined) {
      return res.status(400).json({ error: 'Set a new password when changing the branch username.' });
    }
    if (data.url_slug !== undefined) {
      data.url_slug = String(data.url_slug).trim().toLowerCase();
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.url_slug)) {
        return res.status(400).json({ error: 'Branch slug may contain lowercase letters, numbers, and single hyphens.' });
      }
      const duplicate = await pool.query('SELECT id FROM branches WHERE url_slug = $1 AND id <> $2', [data.url_slug, id]);
      if (duplicate.rows.length) return res.status(409).json({ error: 'This branch URL is already assigned to another branch.' });
    }
    if (data.branch_login_enabled !== undefined && typeof data.branch_login_enabled !== 'boolean') {
      return res.status(400).json({ error: 'Branch login enabled must be true or false.' });
    }
    if (requestedPassword !== undefined) {
      const current = await pool.query(`SELECT login_credentials->>'username' AS username FROM branches WHERE id = $1`, [id]);
      if (!current.rows[0]) return res.status(404).json({ error: 'Branch not found.' });
      const username = normalizedUsername === undefined ? current.rows[0].username : normalizedUsername;
      if (!username) return res.status(400).json({ error: 'Set a branch username before setting a password.' });
      data.login_credentials = JSON.stringify({
        username,
        password: await bcrypt.hash(normalizedPassword, 12)
      });
      data.branch_visible_password = normalizedPassword;
      data.branch_login_enabled = true;
      data.is_active = true;
    }
    const keys = Object.keys(data); const values = Object.values(data);
    if (!keys.length) return res.status(400).json({ error: 'No branch changes were provided.' });
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', '); values.push(id);
    const result = await pool.query(`UPDATE branches SET ${setClause} WHERE id = $${values.length} RETURNING id, branch_code, branch_name, city, state, address, phone, email, incharge_name, url_slug, branch_login_enabled, login_credentials->>'username' AS branch_login_username, is_active`, values);
    if (!result.rows[0]) return res.status(404).json({ error: 'Branch not found.' });
    res.json({
      ...result.rows[0],
      ...(requestedPassword !== undefined ? {
        branch_login_username: normalizedUsername || result.rows[0].branch_login_username,
        visiblePassword: normalizedPassword,
        branch_login_enabled: true,
        is_active: true
      } : {})
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/branches/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE branches SET is_active = FALSE, is_deleted = TRUE, deleted_at = NOW()
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE RETURNING id`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Branch not found.' });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
}); 

// ==========================================
// BRANCH LOGIN & PORTAL SYSTEM
// ==========================================
function generateSlug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

app.post('/api/branches/:id/branch-login', authMiddleware, async (req, res) => {
  return setBranchLogin(req, res);
});

app.post('/api/branches/:id/reset-login', authMiddleware, async (req, res) => {
  return setBranchLogin(req, res);
});

async function setBranchLogin(req, res) {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can set branch login credentials.' });
    const branchId = Number(req.params.id);
    const {
      username: requestedUsername,
      branchUsername,
      password: rawPassword,
      newPassword,
      url_slug: requestedSlug,
      branchSlug
    } = req.body || {};
    const username = requestedUsername ?? branchUsername;
    const password = rawPassword ?? newPassword;
    const normalizedUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const normalizedPassword = typeof password === 'string' ? password.trim() : '';
    if (!Number.isSafeInteger(branchId) || branchId < 1) return res.status(400).json({ error: 'Invalid branch id.' });
    if (!normalizedUsername || normalizedUsername.length > 100 || !normalizedPassword || normalizedPassword.length < 12 || Buffer.byteLength(normalizedPassword, 'utf8') > 72) {
      return res.status(400).json({ error: 'Enter a username and a password between 12 and 72 bytes.' });
    }
    const branchResult = await pool.query('SELECT id, branch_code, branch_name, city, state, url_slug FROM branches WHERE id = $1', [branchId]);
    const branch = branchResult.rows[0];
    if (!branch) return res.status(404).json({ error: 'Branch not found.' });
    const requestedSlugValue = requestedSlug ?? branchSlug;
    const slug = typeof requestedSlugValue === 'string' && requestedSlugValue.trim()
      ? requestedSlugValue.trim().toLowerCase()
      : branch.url_slug || generateSlug(branch.branch_name || branch.city || branch.branch_code);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return res.status(400).json({ error: 'Invalid branch URL slug.' });
    if (!slug) return res.status(400).json({ error: 'Set a branch city or code before configuring login.' });
    const duplicate = await pool.query('SELECT id FROM branches WHERE url_slug = $1 AND id <> $2', [slug, branchId]);
    if (duplicate.rows.length) return res.status(409).json({ error: 'This branch URL is already assigned to another branch.' });
    const passwordHash = await bcrypt.hash(normalizedPassword, 12);
    const credentials = JSON.stringify({ username: normalizedUsername, password: passwordHash });
    const updatedResult = await pool.query(`UPDATE branches SET url_slug = $1, branch_login_enabled = TRUE, is_active = TRUE, login_credentials = $2::jsonb, branch_visible_password = $3 WHERE id = $4 RETURNING id, branch_code, branch_name, city, state, url_slug, branch_login_enabled, is_active`, [slug, credentials, normalizedPassword, branchId]);
    const updatedBranch = updatedResult.rows[0];
    await logAudit('SETUP', 'branch_login', branchId, `Configured branch login for ${branch.branch_name}`, req.user.username);
    return res.json({
      success: true,
      branch: updatedBranch,
      username: normalizedUsername,
      password: normalizedPassword,
      credentials: { username: normalizedUsername, password: normalizedPassword },
      portal_url: `/#/branch-login/${slug}`
    });
  } catch (err) {
    console.error('Branch login setup failed:', err);
    return res.status(500).json({ error: 'Unable to set branch login credentials.' });
  }
}

app.post('/api/branches/create', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can create branches' });
    const {
      branch_name, branch_code: requestedBranchCode, city, state, address, phone, email, incharge_name,
      url_slug: requestedSlug, username, password, branch_login_enabled: loginEnabled = true
    } = req.body;
    if (typeof branch_name !== 'string' || !branch_name.trim() || typeof city !== 'string' || !city.trim() || typeof incharge_name !== 'string' || !incharge_name.trim()) {
      return res.status(400).json({ error: 'Branch name, city, and incharge name are required' });
    }
    if (requestedBranchCode && (typeof requestedBranchCode !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(requestedBranchCode.trim().toUpperCase()))) {
      return res.status(400).json({ error: 'Branch code may contain only letters, numbers, and single hyphens.' });
    }
    const slug = typeof requestedSlug === 'string' && requestedSlug.trim()
      ? requestedSlug.trim().toLowerCase()
      : generateSlug(branch_name);
    if (!slug) return res.status(400).json({ error: 'Branch name must include letters or numbers.' });
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return res.status(400).json({ error: 'Invalid branch URL slug.' });
    if (typeof loginEnabled !== 'boolean') return res.status(400).json({ error: 'Branch login enabled must be true or false.' });
    if (loginEnabled && (
      typeof username !== 'string' || !username.trim() ||
      typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72
    )) {
      return res.status(400).json({ error: 'Set a username and a password between 12 and 72 bytes, or disable branch login.' });
    }
    const normalizedUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const normalizedPassword = typeof password === 'string' ? password.trim() : '';
    if (loginEnabled && normalizedPassword.length < 12) {
      return res.status(400).json({ error: 'Password must be at least 12 characters after trimming.' });
    }
    const branch_code = requestedBranchCode ? requestedBranchCode.trim().toUpperCase() : slug.toUpperCase().slice(0, 6);
    const existing = await pool.query('SELECT id FROM branches WHERE url_slug = $1 OR branch_code = $2', [slug, branch_code]);
    if (existing.rows.length > 0) return res.status(409).json({ error: 'A branch with this city URL already exists. Use a unique city or code.' });
    const loginCredentials = loginEnabled
      ? JSON.stringify({ username: normalizedUsername, password: await bcrypt.hash(normalizedPassword, 12) })
      : null;
    const result = await pool.query(`INSERT INTO branches (branch_code, branch_name, city, state, address, phone, email, incharge_name, url_slug, is_active, branch_login_enabled, login_credentials, branch_visible_password, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$10,$11::jsonb,$12,'active') RETURNING id, branch_code, branch_name, city, state, incharge_name, url_slug, branch_login_enabled, login_credentials->>'username' AS branch_login_username, is_active, status`, [branch_code, branch_name, city, state, address || '', phone || '', email || '', incharge_name, slug, loginEnabled, loginCredentials, loginEnabled ? normalizedPassword : '']);
    const branch = result.rows[0];
    const portal_url = `/#/branch-login/${slug}`;
    await logAudit('CREATE', 'branches', branch.id, `Created branch: ${branch_name}`, req.user.username);
    res.json({ success: true, branch: { ...branch, portal_url } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/branch/info/:slug', noCacheHeaders, async (req, res) => {
  try {
    const result = await pool.query(`SELECT id, branch_code, branch_name, city, state, incharge_name, phone, email, is_active, url_slug FROM branches WHERE url_slug = $1`, [req.params.slug]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Branch not found' });
    const branch = result.rows[0];
    if (!branch.is_active) return res.status(403).json({ error: 'Branch is inactive' });
    res.json({ success: true, branch });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/branch/login', (req, res) => {
  res.status(410).json({ error: 'This login endpoint is retired. Use the branch-specific login URL.' });
});

// ==========================================
// CONSIGNMENTS (ROLE BASED FIXED)
// ==========================================
function incrementStationerySerial(value) {
  const match = String(value || '').match(/^(.*?)(\d+)$/);
  if (!match) return value || null;
  return `${match[1]}${(BigInt(match[2]) + 1n).toString().padStart(match[2].length, '0')}`;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatDocumentNumber(prefix, serial, width) {
  return `${prefix}${String(serial).padStart(Number(width) || 1, '0')}`;
}

async function getBranchDocumentNumber(db, branchId, seriesType) {
  const seriesResult = await db.query(
    `SELECT * FROM document_series
     WHERE branch_id = $1 AND series_type = $2 AND is_active = TRUE
     ORDER BY id DESC LIMIT 1`,
    [branchId, seriesType]
  );
  const series = seriesResult.rows[0];
  const table = seriesType === 'bilty' ? 'consignments' : 'bill_book';
  const column = seriesType === 'bilty' ? 'lr_no' : 'bill_no';
  const prefix = series?.prefix || (seriesType === 'bilty' ? 'BTC-' : 'BTC/BILL/');
  const pattern = `^${escapeRegex(prefix)}([0-9]+)$`;
  const branch = await db.query('SELECT branch_code FROM branches WHERE id = $1', [branchId]);
  const legacyBranchCodes = branchCodeAliases(branch.rows[0]?.branch_code);
  const lastResult = await db.query(
    `SELECT COALESCE(MAX((regexp_match(${column}, $3))[1]::BIGINT), 0) AS last_serial
     FROM ${table}
     WHERE (branch_id = $1 OR (
       branch_id IS NULL
       AND UPPER(TRIM(COALESCE(branch_code, ''))) = ANY($2::TEXT[])
     ))
       AND ${column} ~* $3`,
    [branchId, legacyBranchCodes, pattern]
  );
  const storedLast = BigInt(series?.last_used_number || 0);
  const recordedLast = BigInt(lastResult.rows[0]?.last_serial || 0);
  const start = BigInt(series?.start_number || 1);
  const nextSerial = [storedLast + 1n, recordedLast + 1n, start].reduce((largest, value) =>
    value > largest ? value : largest
  );
  return {
    number: formatDocumentNumber(prefix, nextSerial, series?.digit_width || 5),
    branch_id: branchId,
    prefix,
    series_id: series?.id || null,
    series_type: seriesType,
    start_number: series?.start_number || null,
    end_number: series?.end_number || null,
    last_used_number: series ? String([storedLast, recordedLast].reduce((largest, value) =>
      value > largest ? value : largest
    )) : String(recordedLast)
  };
}

async function recordDocumentSeriesUsage(client, branchId, seriesType, documentNumber) {
  if (!branchId || !documentNumber) return;
  await updateDocumentSeriesUsage(client, branchId, seriesType, documentNumber);
}

async function recordBillDocumentSeriesUsage(client, branchId, documentNumber) {
  if (!branchId || !documentNumber) return;
  try {
    await client.query('SAVEPOINT bill_document_series_usage');
    await updateDocumentSeriesUsage(client, branchId, 'bill', documentNumber);
    await client.query('RELEASE SAVEPOINT bill_document_series_usage');
  } catch (error) {
    try {
      await client.query('ROLLBACK TO SAVEPOINT bill_document_series_usage');
      await client.query('RELEASE SAVEPOINT bill_document_series_usage');
    } catch (rollbackError) {
      console.error('Unable to roll back the bill-series update savepoint:', rollbackError.message);
    }
    console.error('Unable to update bill series usage; bill save will continue:', error.message);
  }
}

async function updateDocumentSeriesUsage(db, branchId, seriesType, documentNumber) {
  let activeResult = await db.query(
    `SELECT id, prefix, start_number, end_number
     FROM document_series
     WHERE branch_id = $1 AND series_type = $2 AND is_active = TRUE
     LIMIT 1`,
    [branchId, seriesType]
  );
  let series = activeResult.rows[0];
  if (!series) {
    const match = String(documentNumber).match(/^(.*?)(\d+)$/);
    if (!match || !/^[A-Za-z0-9/-]+$/.test(match[1]) || /\d$/.test(match[1])) return;
    const serial = BigInt(match[2]);
    const endNumber = serial > 99999n ? serial : 99999n;
    const created = await db.query(
      `INSERT INTO document_series
         (branch_id, series_type, prefix, start_number, end_number, digit_width, last_used_number, created_by)
       VALUES ($1, $2, $3, 1, $4, $5, $6, 'automatic')
       ON CONFLICT DO NOTHING
       RETURNING id, prefix, start_number, end_number`,
      [branchId, seriesType, match[1], endNumber.toString(), match[2].length, serial.toString()]
    );
    series = created.rows[0];
    if (!series) {
      activeResult = await db.query(
        `SELECT id, prefix, start_number, end_number
         FROM document_series
         WHERE branch_id = $1 AND series_type = $2 AND is_active = TRUE
         LIMIT 1`,
        [branchId, seriesType]
      );
      series = activeResult.rows[0];
    }
  }
  if (!series) return;
  const match = String(documentNumber).match(new RegExp(`^${escapeRegex(series.prefix)}(\\d+)$`, 'i'));
  if (!match) return;
  const serial = BigInt(match[1]);
  if (serial >= BigInt(series.start_number)) {
    await db.query(
      `UPDATE document_series SET last_used_number = GREATEST(last_used_number, $1)
       WHERE id = $2`,
      [serial.toString(), series.id]
    );
  }
}

const documentSeriesTypes = new Set(['bilty', 'bill']);
const documentSeriesSources = { bilty: ['consignments', 'lr_no'], bill: ['bill_book', 'bill_no'] };

app.get('/api/document-series', authMiddleware, async (req, res) => {
  const seriesType = String(req.query.type || '').toLowerCase();
  if (!documentSeriesTypes.has(seriesType)) {
    return res.status(400).json({ success: false, error: 'Series type must be bilty or bill.' });
  }
  try {
    let branchId;
    let branch = String(req.query.branch || '').trim();
    if (req.user.role === 'admin') {
      branch = canonicalBranchCode(req.headers['x-branch-slug'] || req.query.branch_id || req.query.branch || req.query.branch_code || '');
      const branchResult = branch
        ? await pool.query(
          `SELECT id, branch_code FROM branches
           WHERE (id::TEXT = $1 OR LOWER(COALESCE(url_slug, '')) = LOWER($1)
             OR LOWER(COALESCE(branch_code, '')) = LOWER($1))
             AND COALESCE(is_active, TRUE) = TRUE
           LIMIT 1`,
          [branch]
        )
        : { rows: [] };
      if (!branchResult.rows[0]) {
        return res.status(200).json({
          success: true, branch, type: seriesType,
          prefix: seriesType === 'bilty' ? 'BTC-' : 'BTC/BILL/',
          lastUsed: 0, next: null
        });
      }
      branchId = Number(branchResult.rows[0].id);
      branch = branchResult.rows[0].branch_code || branch;
    } else {
      branchId = safeUserBranchId(req);
    }
    if (!branchId) {
      return res.json({
        success: true,
        branch,
        type: seriesType,
        prefix: seriesType === 'bilty' ? 'BTC-' : 'BTC/BILL/',
        lastUsed: 0,
        next: null
      });
    }
    const [number, branchResult] = await Promise.all([
      getBranchDocumentNumber(pool, branchId, seriesType),
      pool.query('SELECT branch_code FROM branches WHERE id = $1', [branchId])
    ]);
    branch = branchResult.rows[0]?.branch_code || branch;
    const lastUsed = BigInt(number.last_used_number || 0);
    const serialMatch = number.number.match(/(\d+)$/);
    const nextSerial = serialMatch ? BigInt(serialMatch[1]) : lastUsed + 1n;
    const next = Number.isSafeInteger(Number(nextSerial)) ? Number(nextSerial) : String(nextSerial);
    res.json({
      success: true,
      branch,
      type: seriesType,
      prefix: number.prefix,
      lastUsed: Number.isSafeInteger(Number(lastUsed)) ? Number(lastUsed) : String(lastUsed),
      next,
      number: number.number,
      ...(seriesType === 'bilty' ? { lr_no: number.number } : { bill_no: number.number }),
      branch_id: branchId,
      fallback: !number.series_id
    });
  } catch (error) {
    console.error('Branch document series lookup failed:', error.message);
    res.status(503).json({ success: false, error: 'Unable to load this branch series.' });
  }
});

app.get('/api/document-series/next-number', authMiddleware, async (req, res) => {
  try {
    const seriesType = String(req.query.type || '').toLowerCase();
    if (!documentSeriesTypes.has(seriesType)) return res.status(400).json({ error: 'Series type must be bilty or bill.' });
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) {
      return res.json({
        number: null,
        fallback: true,
        branch_required: true,
        series_type: seriesType
      });
    }
    const [next, branchResult] = await Promise.all([
      getBranchDocumentNumber(pool, branchId, seriesType),
      pool.query('SELECT branch_name, branch_code FROM branches WHERE id = $1', [branchId])
    ]);
    const branch = branchResult.rows[0] || {};
    res.json({
      ...next,
      number: next.number,
      ...(seriesType === 'bilty' ? { lr_no: next.number } : { bill_no: next.number }),
      branch_name: branch.branch_name || branch.branch_code || '',
      branch_code: branch.branch_code || ''
    });
  } catch (error) {
    console.error('Branch document number generation failed:', error.message);
    res.status(503).json({ error: 'Unable to load this branch series.' });
  }
});

app.get('/api/document-series/validate', authMiddleware, async (req, res) => {
  try {
    const seriesType = String(req.query.type || '').toLowerCase();
    const documentNumber = String(req.query.number || '').trim();
    if (!documentSeriesTypes.has(seriesType) || !documentNumber) {
      return res.status(400).json({ error: 'A series type and document number are required.' });
    }
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) return res.json({ duplicate: false });
    const [table, column] = documentSeriesSources[seriesType];
    const identifier = String(req.query.exclude_id || '').trim();
    const branchResult = await pool.query('SELECT branch_code FROM branches WHERE id = $1', [branchId]);
    const params = [branchId, documentNumber, branchCodeAliases(branchResult.rows[0]?.branch_code)];
    const exclude = identifier ? `AND id::TEXT <> $4` : '';
    if (identifier) params.push(identifier);
    const result = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM ${table}
         WHERE LOWER(${column}) = LOWER($2)
           AND (
             branch_id = $1
             OR (
               branch_id IS NULL
               AND UPPER(TRIM(COALESCE(branch_code, ''))) = ANY($3::TEXT[])
             )
           )
           ${exclude}
       ) AS duplicate`,
      params
    );
    res.json({ duplicate: result.rows[0]?.duplicate === true, branch_id: branchId });
  } catch (error) {
    console.error('Branch document number validation failed:', error.message);
    res.status(503).json({ error: 'Unable to check this branch number.' });
  }
});

app.get('/api/document-series/status', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const where = branchId === null ? '' : 'WHERE b.id = $1';
    const result = await pool.query(
      `SELECT b.id AS branch_id, b.branch_name, b.branch_code, b.url_slug,
              types.series_type, s.id AS series_id, s.prefix, s.start_number,
              s.end_number, s.digit_width, s.last_used_number
       FROM branches AS b
       CROSS JOIN (VALUES ('bilty'::TEXT), ('bill'::TEXT)) AS types(series_type)
       LEFT JOIN document_series AS s
         ON s.branch_id = b.id AND s.series_type = types.series_type AND s.is_active = TRUE
       ${where}
       ORDER BY b.branch_name, types.series_type`,
      branchId === null ? [] : [branchId]
    );
    const data = result.rows.map((row) => {
      const start = row.start_number == null ? null : BigInt(row.start_number);
      const end = row.end_number == null ? null : BigInt(row.end_number);
      const last = row.last_used_number == null ? null : BigInt(row.last_used_number);
      const next = start === null ? null : (last + 1n > start ? last + 1n : start);
      const remaining = end === null || next === null ? null : Number(end >= next ? end - next + 1n : 0n);
      const status = remaining === null
        ? 'Series Not Added'
        : remaining === 0
          ? 'Khatam'
          : remaining <= 10
            ? 'Khatam Hone Wala'
            : 'Active';
      return {
        ...row,
        series_start: start === null ? null : formatDocumentNumber(row.prefix, start, row.digit_width),
        series_end: end === null ? null : formatDocumentNumber(row.prefix, end, row.digit_width),
        last_used: last === null || last < start ? null : formatDocumentNumber(row.prefix, last, row.digit_width),
        next_number: next === null ? null : formatDocumentNumber(row.prefix, next, row.digit_width),
        remaining,
        status
      };
    });
    res.json({ data });
  } catch (error) {
    console.error('Branch document series status failed:', error.message);
    res.status(503).json({ error: 'Unable to load branch series status.' });
  }
});

app.post('/api/document-series', authMiddleware, async (req, res) => {
  let client;
  try {
    const seriesType = String(req.body?.series_type || '').toLowerCase();
    const prefix = String(req.body?.prefix || '').trim();
    const startNumber = Number(req.body?.start_number);
    const endNumber = Number(req.body?.end_number);
    if (!documentSeriesTypes.has(seriesType)) return res.status(400).json({ error: 'Series type must be bilty or bill.' });
    if (!/^[A-Za-z0-9/-]+$/.test(prefix) || /\d$/.test(prefix)) {
      return res.status(400).json({ error: 'Enter a valid series prefix, such as BTC-.' });
    }
    if (!Number.isSafeInteger(startNumber) || startNumber <= 0 ||
        !Number.isSafeInteger(endNumber) || endNumber < startNumber) {
      return res.status(400).json({ error: 'Enter a valid start and end number.' });
    }
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    if (!branchId) return res.status(400).json({ error: 'Select a branch before adding a series.' });

    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`document-series:${branchId}:${seriesType}`]);
    const overlap = await client.query(
      `SELECT id FROM document_series
       WHERE branch_id = $1 AND series_type = $2 AND LOWER(prefix) = LOWER($3)
         AND start_number <= $5 AND end_number >= $4
       LIMIT 1`,
      [branchId, seriesType, prefix, startNumber, endNumber]
    );
    if (overlap.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ye range pehle se is branch me hai' });
    }
    await client.query(
      'UPDATE document_series SET is_active = FALSE WHERE branch_id = $1 AND series_type = $2 AND is_active = TRUE',
      [branchId, seriesType]
    );
    const inserted = await client.query(
      `INSERT INTO document_series
         (branch_id, series_type, prefix, start_number, end_number, digit_width, last_used_number, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, branch_id, series_type, prefix, start_number, end_number, digit_width, last_used_number, is_active`,
      [branchId, seriesType, prefix, startNumber, endNumber,
        String(startNumber).length, startNumber - 1, req.user.username || 'Unknown']
    );
    await client.query('COMMIT');
    res.status(201).json({ data: inserted.rows[0] });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch((rollbackError) =>
      console.error('Document series rollback failed:', rollbackError.message)
    );
    console.error('Document series creation failed:', error.message);
    res.status(500).json({ error: 'Unable to add this document series.' });
  } finally {
    client?.release();
  }
});

app.get('/api/consignments/track', async (req, res) => {
  try {
    const lr_no = req.query.lr_no;
    if (!lr_no) return res.status(400).json({ error: 'LR number required' });
    const result = await pool.query('SELECT lr_no, lr_date, from_name, to_name, consignor_name, consignee_name, status, pod_status, branch_code FROM consignments WHERE lr_no = $1 AND COALESCE(is_deleted, FALSE) = FALSE', [lr_no]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Bilty not found' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/consignments/next-number', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) return res.json({ lr_no: '', fallback: true, branch_required: true });
    const next = await getBranchDocumentNumber(pool, branchId, 'bilty');
    res.json({ ...next, lr_no: next.number });
  } catch (err) {
    console.error('Consignment number generation error:', err.message);
    res.status(503).json({ error: 'Unable to load this branch series.' });
  }
});

app.get('/api/next-lr', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) return res.json({ lr_no: '', fallback: true, branch_required: true });
    const next = await getBranchDocumentNumber(pool, branchId, 'bilty');
    res.json({ ...next, lr_no: next.number });
  } catch (error) {
    console.error('LR number generation error:', error.message);
    res.status(503).json({ error: 'Unable to load this branch series.' });
  }
});

app.get(['/api/consignments', '/api/bilty-list'], authMiddleware, async (req, res) => {
  try {
    const userRole = String(req.user.role || '').toLowerCase();
    const isAdmin = userRole === 'admin';
    const userBranchId = Number(req.user.branch_id);
    const userBranchCode = req.user.branch_code || null;
    const search = String(req.query.search || '').trim();
    const lrNumber = String(req.query.lrNumber || '').trim();

    if (!isAdmin && (!Number.isSafeInteger(userBranchId) || userBranchId <= 0)) {
      return res.status(403).json({ error: 'Your account is not assigned to a branch' });
    }

    let effectiveBranchId = isAdmin ? null : userBranchId;
    let effectiveBranchCode = userBranchCode;

    if (isAdmin) {
      const selectedBranch = canonicalBranchCode(
        req.query.branch ?? req.query.branch_id ?? req.headers['x-branch-slug'] ?? ''
      );
      if (selectedBranch && !ALL_BRANCH_VALUES.has(selectedBranch.toLowerCase())) {
        const branchResult = await pool.query(
          `SELECT id, branch_code FROM branches
           WHERE (LOWER(COALESCE(url_slug, '')) = LOWER($1)
             OR LOWER(COALESCE(branch_code, '')) = LOWER($1)
             OR id::TEXT = $1)
             AND COALESCE(is_active, TRUE) = TRUE
           LIMIT 1`,
          [selectedBranch]
        );
        if (!branchResult.rows[0]) return res.status(404).json({ error: 'The selected branch was not found.' });
        effectiveBranchId = Number(branchResult.rows[0].id);
        effectiveBranchCode = branchResult.rows[0].branch_code || null;
      } else {
        effectiveBranchId = null;
        effectiveBranchCode = null;
      }
    }

    const searchCond = buildConsignmentBranchCondition(effectiveBranchId, effectiveBranchCode, 3);
    const listCond = buildConsignmentBranchCondition(effectiveBranchId, effectiveBranchCode, 1);
    let result;
    if (lrNumber) {
      if (isAdmin && !effectiveBranchId) {
        return res.status(400).json({ error: 'Select a branch before looking up an LR number.' });
      }
      const numberBranch = buildConsignmentBranchCondition(effectiveBranchId, effectiveBranchCode, 2);
      result = await pool.query(
        `SELECT id, lr_no FROM consignments
         WHERE LOWER(lr_no) = LOWER($1) AND COALESCE(is_deleted, FALSE) = FALSE
         ${numberBranch.sql ? `AND ${numberBranch.sql}` : ''} LIMIT 1`,
        [lrNumber, ...numberBranch.params]
      );
    } else if (isAdmin) {
      if (search) {
        result = await pool.query(`SELECT * FROM consignments WHERE COALESCE(is_deleted, FALSE) = FALSE ${searchCond.sql ? `AND ${searchCond.sql}` : ''} AND lr_no ILIKE $1 ORDER BY (lr_no = $2) DESC, id DESC LIMIT 100`, [`%${search}%`, search, ...searchCond.params]);
      } else {
        result = await pool.query(`SELECT * FROM consignments WHERE COALESCE(is_deleted, FALSE) = FALSE ${listCond.sql ? `AND ${listCond.sql}` : ''} ORDER BY id DESC`, listCond.params);
      }
    } else {
      const branchCondition = buildConsignmentBranchCondition(userBranchId, userBranchCode, 1);
      if (search) {
        result = await pool.query(`SELECT * FROM consignments WHERE ${branchCondition.sql} AND COALESCE(is_deleted, FALSE) = FALSE AND lr_no ILIKE $3 ORDER BY (lr_no = $4) DESC, id DESC LIMIT 100`, [...branchCondition.params, `%${search}%`, search]);
      } else {
        result = await pool.query(`SELECT * FROM consignments WHERE ${branchCondition.sql} AND COALESCE(is_deleted, FALSE) = FALSE ORDER BY id DESC`, branchCondition.params);
      }
    }

    res.json({ data: result.rows, total: result.rows.length });
  } catch (err) { 
    console.error('GET /api/consignments failed:', {
      message: err.message,
      code: err.code || null,
      detail: err.detail || null,
      stack: err.stack
    });
    res.status(503).json({
      error: 'Consignments are temporarily unavailable because the database could not be queried.',
      details: err.message,
      code: err.code || null
    });
  }
});

app.get('/api/consignments/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const result = await pool.query(
      `SELECT * FROM consignments WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition}`,
      params
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ✅ FIX 3: Enhanced POST /api/consignments with Detailed Error Logging
app.post('/api/consignments', authMiddleware, async (req, res) => {
  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    const { vehicle_no, customer_code_consignor, customer_code_consignee, basis_of_booking, total_cft_cmt, insurance_policy_no, ...requestData } = req.body;
    const c = { ...requestData };
    if ((!c.actual_weight || Number(c.actual_weight) === 0) && (c.act_wt ?? c.actWt) != null) c.actual_weight = c.act_wt ?? c.actWt;
    if ((!c.charged_weight || Number(c.charged_weight) === 0) && (c.chg_wt ?? c.chgWt) != null) c.charged_weight = c.chg_wt ?? c.chgWt;
    if ((!c.no_of_packages || Number(c.no_of_packages) === 0) && c.package_count != null) c.no_of_packages = c.package_count;
    if (c.package_count == null && c.no_of_packages != null) c.package_count = c.no_of_packages;
    delete c.act_wt; delete c.chg_wt; delete c.actWt; delete c.chgWt;
    if (!c.method_of_packing && c.package_type) c.method_of_packing = c.package_type;
    if (!c.package_type && c.method_of_packing) c.package_type = c.method_of_packing;
    if (!c.lorry_no && vehicle_no) c.lorry_no = vehicle_no;
    if (!c.consignor_code && customer_code_consignor) c.consignor_code = customer_code_consignor;
    if (!c.consignee_code && customer_code_consignee) c.consignee_code = customer_code_consignee;
    if (!c.basis_booking && basis_of_booking) c.basis_booking = basis_of_booking;
    if (!c.total_cft && total_cft_cmt) c.total_cft = total_cft_cmt;
    if (!c.policy_no && insurance_policy_no) c.policy_no = insurance_policy_no;
    if (c.mr_active !== true) {
      for (const key of Object.keys(c)) { if (key.startsWith('mr_')) delete c[key]; }
    }
    if (req.user.role === 'admin') {
      const selectedBranchId = await resolveAdminBranchId(req, res, c);
      if (selectedBranchId === undefined) return;
      if (!selectedBranchId) return res.status(400).json({ error: 'Select a branch before creating a Bilty.' });
      c.branch_id = selectedBranchId;
      const branchResult = await client.query('SELECT branch_code FROM branches WHERE id = $1', [selectedBranchId]);
      c.branch_code = branchResult.rows[0]?.branch_code || c.branch_code || null;
    } else {
      c.branch_id = safeUserBranchId(req);
      if (!c.branch_id) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
      if (!c.branch_code && req.user.branch_code) c.branch_code = req.user.branch_code;
    }
    if (!c.status) c.status = 'Booked';
    if (!c.payment_status) c.payment_status = c.basis_booking === 'PAID' ? 'Paid' : 'Unpaid';
    if (!c.created_by) c.created_by = req.user.username;
    if (!c.lr_date) c.lr_date = new Date().toISOString().split('T')[0];
    if (!c.eway_valid_upto) c.eway_valid_upto = null;
    c.lr_no = typeof c.lr_no === 'string' ? c.lr_no.trim() : '';
    if (c.lr_no && !/^[A-Za-z0-9/-]+$/.test(c.lr_no)) return res.status(400).json({ error: 'LR number may only contain letters, numbers, hyphens, or slashes' });
    
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`document-series:${c.branch_id}:bilty`]);
    if (!c.lr_no) c.lr_no = (await getBranchDocumentNumber(client, c.branch_id, 'bilty')).number;
    const duplicate = await client.query(
      `SELECT lr_no
       FROM consignments
       WHERE LOWER(lr_no) = LOWER($1)
         AND (
           branch_id = $2
           OR (
             branch_id IS NULL
             AND UPPER(TRIM(COALESCE(branch_code, ''))) = ANY($3::TEXT[])
           )
         )
       LIMIT 1`,
      [c.lr_no, c.branch_id, branchCodeAliases(c.branch_code)]
    );
    if (duplicate.rows.length) {
      const suggestedNumber = (await getBranchDocumentNumber(client, c.branch_id, 'bilty')).number;
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(409).json({
        error: `LR number ${c.lr_no} already exists in this branch.`,
        suggested_number: suggestedNumber
      });
    }
    const colRes = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'consignments'");
    const validCols = new Set(colRes.rows.map(r => r.column_name));
    const finalKeys = [];
    const finalVals = [];
    for (const [k, v] of Object.entries(c)) {
      if (validCols.has(k)) { finalKeys.push('"' + k + '"'); finalVals.push(v === "" ? null : v); }
    }
    const placeholders = finalKeys.map((_, i) => "$" + (i + 1)).join(", ");
    const result = await client.query("INSERT INTO consignments (" + finalKeys.join(", ") + ") VALUES (" + placeholders + ") RETURNING *", finalVals);
    await recordDocumentSeriesUsage(client, c.branch_id, 'bilty', result.rows[0].lr_no);
    await useStock(client, 'bilty_book', result.rows[0].lr_no, req.user.username, c.branch_id);
    let stationeryWarning = null;
    if (c.branch_id) {
      const stationeryStock = await client.query(
        `SELECT remaining, current_running_serial
         FROM stationery_stocks
         WHERE branch_id = $1 AND book_type = 'bilty_book'
         FOR UPDATE`,
        [c.branch_id]
      );
      const stockRow = stationeryStock.rows[0];
      if (stockRow && Number(stockRow.remaining) > 0) {
        const usedSerial = stockRow.current_running_serial || null;
        const nextSerial = incrementStationerySerial(usedSerial);
        const updatedStock = await client.query(
          `UPDATE stationery_stocks
           SET used = used + 1, remaining = remaining - 1,
               current_running_serial = $2, updated_at = NOW()
           WHERE branch_id = $1 AND book_type = 'bilty_book'
           RETURNING remaining`,
          [c.branch_id, nextSerial]
        );
        await client.query(
          `INSERT INTO stationery_stock_history
             (branch_id, book_type, action, quantity, remaining, reference, performed_by,
              current_running_serial, bilty_no)
           VALUES ($1, 'bilty_book', 'used', 1, $2, $3, $4, $5, $3)`,
          [c.branch_id, updatedStock.rows[0].remaining, result.rows[0].lr_no, req.user.username, usedSerial]
        );
        if (Number(updatedStock.rows[0].remaining) === 0) {
          const branchResult = await client.query('SELECT branch_name FROM branches WHERE id = $1', [c.branch_id]);
          stationeryWarning = `${branchResult.rows[0]?.branch_name || 'This branch'} Bilty Book stock is low. Please add stock.`;
        }
      } else {
        const branchResult = await client.query('SELECT branch_name FROM branches WHERE id = $1', [c.branch_id]);
        stationeryWarning = `${branchResult.rows[0]?.branch_name || 'This branch'} Bilty Book stock is exhausted. Please add stock.`;
      }
    }
    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ ...result.rows[0], ...(stationeryWarning ? { warning: stationeryWarning } : {}) });
  } catch (err) {
    // 🚨 DETAILED ERROR LOGGING FOR DEBUGGING
    console.error('--- CONSIGNMENTS POST ERROR START ---');
    console.error('Error Code    :', err.code);
    console.error('Error Message :', err.message);
    console.error('Error Detail  :', err.detail);
    console.error('Error Stack   :', err.stack);
    console.error('--- CONSIGNMENTS POST ERROR END ---');

    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (rollbackErr) { console.error('Consignment transaction rollback failed:', rollbackErr.message); }
    }
    if (err.code === '42703') return res.status(400).json({ error: 'Invalid field in request. Please check the data.' });
    if (err.code === 'STATIONERY_STOCK_UNAVAILABLE') return res.status(409).json({ error: err.message });
    
    res.status(500).json({ 
      error: 'Failed to save consignment', 
      details: err.message,
      code: err.code
    });
  } finally {
    if (client) client.release();
  }
});

app.put('/api/consignments/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const id = req.params.id; const data = { ...req.body }; delete data.id; delete data.created_at; data.updated_at = new Date().toISOString();
    delete data.branch_id;
    delete data.branch_code;
    if ((!data.actual_weight || Number(data.actual_weight) === 0) && (data.act_wt ?? data.actWt) != null) data.actual_weight = data.act_wt ?? data.actWt;
    if ((!data.charged_weight || Number(data.charged_weight) === 0) && (data.chg_wt ?? data.chgWt) != null) data.charged_weight = data.chg_wt ?? data.chgWt;
    if ((!data.no_of_packages || Number(data.no_of_packages) === 0) && data.package_count != null) data.no_of_packages = data.package_count;
    if (data.package_count == null && data.no_of_packages != null) data.package_count = data.no_of_packages;
    const columnAliases = { vehicle_no: 'lorry_no', customer_code_consignor: 'consignor_code', customer_code_consignee: 'consignee_code', basis_of_booking: 'basis_booking', total_cft_cmt: 'total_cft', insurance_policy_no: 'policy_no' };
    for (const [field, column] of Object.entries(columnAliases)) {
      if (field in data) { data[column] = data[field]; delete data[field]; }
    }
    delete data.act_wt; delete data.chg_wt; delete data.actWt; delete data.chgWt;
    if (data.package_type && !data.method_of_packing) data.method_of_packing = data.package_type;
    if (data.method_of_packing && !data.package_type) data.package_type = data.method_of_packing;
    if (data.mr_active !== true) {
      const explicitlyDisabledMr = data.mr_active === false;
      for (const key of Object.keys(data)) { if (key.startsWith('mr_')) delete data[key]; }
      if (explicitlyDisabledMr) data.mr_active = false;
    }
    const keys = Object.keys(data); const values = Object.values(data);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', '); values.push(id);
    const branchCondition = branchId === null ? '' : ` AND branch_id = $${values.length + 1}`;
    if (branchId !== null) values.push(branchId);
    const result = await pool.query(`UPDATE consignments SET ${setClause} WHERE id = $${values.length - (branchId === null ? 0 : 1)}${branchCondition} RETURNING *`, values);
    if (!result.rows[0]) return res.status(404).json({ error: 'Bilty not found.' });
    try {
      await updateDocumentSeriesUsage(pool, result.rows[0].branch_id, 'bilty', result.rows[0].lr_no);
    } catch (seriesError) {
      console.error('Unable to update Bilty series usage after edit:', seriesError.message);
    }
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/consignments/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branchCondition = branchId === null ? '' : ' AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const result = await pool.query(`UPDATE consignments SET is_deleted = TRUE, deleted_at = NOW() WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branchCondition} RETURNING id`, params);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Bilty not found' });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// POD
// ==========================================
app.get('/api/pod', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const result = await pool.query(
      `SELECT * FROM pod_records ${branch.sql ? `WHERE ${branch.sql}` : ''} ORDER BY id DESC LIMIT 200`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/pod error:', err.message); res.status(503).json({ error: 'POD records are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/pod', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const { lr_no, delivery_date, delivered_by, receiver_name, receiver_signature, receiver_phone, delivery_remarks, photo_url } = req.body;
    if (branchId !== null) {
      const consignment = await pool.query(
        'SELECT id FROM consignments WHERE lr_no = $1 AND branch_id = $2 AND COALESCE(is_deleted, FALSE) = FALSE',
        [lr_no, branchId]
      );
      if (!consignment.rows[0]) return res.status(403).json({ error: 'Referenced bilty does not belong to the selected branch.' });
    }
    const result = await pool.query(`INSERT INTO pod_records (lr_no, branch_id, delivery_date, delivered_by, receiver_name, receiver_signature, receiver_phone, delivery_remarks, photo_url, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Delivered') RETURNING *`, [lr_no, branchId, delivery_date, delivered_by, receiver_name, receiver_signature, receiver_phone, delivery_remarks, photo_url]);
    const branch = buildBranchCondition({ branchId }, 3);
    await pool.query(
      `UPDATE consignments SET pod_status = 'Delivered', pod_date = $1 WHERE lr_no = $2${branch.sql ? ` AND ${branch.sql}` : ''}`,
      [delivery_date, lr_no, ...branch.params]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// DRIVERS & VEHICLES
// ==========================================
app.get('/api/drivers', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branchClause = branchId === null ? '' : 'AND branch_id = $1';
    const result = await pool.query(
      `SELECT * FROM drivers WHERE COALESCE(status, 'Active') = 'Active' ${branchClause} ORDER BY driver_name`,
      branchId === null ? [] : [branchId]
    );
    res.json({ data: result.rows });
  }
  catch (err) { console.error('GET /api/drivers error:', err.message); res.status(503).json({ error: 'Drivers are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/drivers', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const data = { ...req.body, branch_id: branchId };
    const keys = Object.keys(data); const values = Object.values(data);
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
    const result = await pool.query(`INSERT INTO drivers (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/drivers/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const id = req.params.id; const data = { ...req.body }; delete data.id; delete data.created_at;
    delete data.branch_id;
    const keys = Object.keys(data); const values = Object.values(data);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', '); values.push(id);
    const branch = buildBranchCondition({ branchId }, values.length + 1);
    values.push(...branch.params);
    const result = await pool.query(`UPDATE drivers SET ${setClause} WHERE id = $${keys.length + 1}${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING *`, values);
    if (!result.rows[0]) return res.status(404).json({ error: 'Driver not found.' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/vehicles', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branchClause = branchId === null ? '' : 'AND branch_id = $1';
    const result = await pool.query(
      `SELECT * FROM vehicles WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(status, 'Active') = 'Active' ${branchClause} ORDER BY vehicle_no`,
      branchId === null ? [] : [branchId]
    );
    res.json({ data: result.rows });
  }
  catch (err) { console.error('GET /api/vehicles error:', err.message); res.status(503).json({ error: 'Vehicles are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/vehicles', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const data = { ...req.body, branch_id: branchId };
    const keys = Object.keys(data); const values = Object.values(data);
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
    const result = await pool.query(`INSERT INTO vehicles (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/vehicles/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 2);
    const result = await pool.query(
      `UPDATE vehicles SET is_deleted = TRUE, deleted_at = NOW(), status = 'Inactive'
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING id`,
      [req.params.id, ...branch.params]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Vehicle not found.' });
    return res.json({ success: true, id: result.rows[0].id });
  } catch (error) {
    console.error('DELETE /api/vehicles error:', error.message);
    return res.status(500).json({ error: 'Unable to archive the vehicle.' });
  }
});

app.get('/api/vehicles/expiring', authMiddleware, async (req, res) => {
  try {
    const thirtyDays = new Date(); thirtyDays.setDate(thirtyDays.getDate() + 30);
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branchClause = branchId === null ? '' : 'AND branch_id = $2';
    const params = [thirtyDays.toISOString().split('T')[0]];
    if (branchId !== null) params.push(branchId);
    const result = await pool.query(
      `SELECT * FROM vehicles
       WHERE COALESCE(is_deleted, FALSE) = FALSE
         AND (insurance_expiry <= $1 OR fitness_expiry <= $1 OR permit_expiry <= $1 OR rc_expiry <= $1)
       ${branchClause}
       ORDER BY insurance_expiry ASC`,
      params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/vehicles/expiring error:', err.message); res.status(503).json({ error: 'Expiring vehicle records are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

// ==========================================
// FREIGHT RATES, MATERIALS, ROUTES
// ==========================================
app.get('/api/freight-rates', authMiddleware, async (req, res) => {
  try { const result = await pool.query("SELECT * FROM freight_rates WHERE COALESCE(is_active, TRUE) = TRUE ORDER BY from_city, to_city"); res.json({ data: result.rows }); }
  catch (err) { console.error('GET /api/freight-rates error:', err.message); res.status(503).json({ error: 'Freight rates are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/freight-rates', authMiddleware, async (req, res) => {
  try {
    const keys = Object.keys(req.body); const values = Object.values(req.body);
    const result = await pool.query(`INSERT INTO freight_rates (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/materials', authMiddleware, async (req, res) => {
  try { const result = await pool.query("SELECT * FROM materials WHERE COALESCE(is_active, TRUE) = TRUE ORDER BY material_name"); res.json({ data: result.rows }); }
  catch (err) { console.error('GET /api/materials error:', err.message); res.status(503).json({ error: 'Materials are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/materials', authMiddleware, async (req, res) => {
  try {
    const keys = Object.keys(req.body); const values = Object.values(req.body);
    const result = await pool.query(`INSERT INTO materials (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/routes', authMiddleware, async (req, res) => {
  try { const result = await pool.query("SELECT * FROM routes WHERE COALESCE(is_active, TRUE) = TRUE ORDER BY from_city, to_city"); res.json({ data: result.rows }); }
  catch (err) { console.error('GET /api/routes error:', err.message); res.status(503).json({ error: 'Routes are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/routes', authMiddleware, async (req, res) => {
  try {
    const keys = Object.keys(req.body); const values = Object.values(req.body);
    const result = await pool.query(`INSERT INTO routes (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// PARTY LEDGER & OUTSTANDING
// ==========================================
app.get('/api/ledger/:partyCode', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 2);
    const branchCondition = branch.sql ? `AND ${branch.sql}` : '';
    const params = [req.params.partyCode, ...branch.params];
    const result = await pool.query(`SELECT * FROM party_ledger WHERE party_code = $1 ${branchCondition} ORDER BY transaction_date DESC`, params);
    const balance = await pool.query(`SELECT COALESCE(SUM(debit),0) - COALESCE(SUM(credit),0) as balance FROM party_ledger WHERE party_code = $1 ${branchCondition}`, params);
    res.json({ data: result.rows, balance: parseFloat(balance.rows[0].balance || 0) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/ledger', authMiddleware, async (req, res) => {
  try {
    const keys = Object.keys(req.body); const values = Object.values(req.body);
    const result = await pool.query(`INSERT INTO party_ledger (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/outstanding', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const conditions = ['COALESCE(is_deleted, FALSE) = FALSE'];
    if (branch.sql) conditions.push(branch.sql);
    const result = await pool.query(
      `SELECT consignor_name as party_name, consignor_code as party_code, branch_code, COUNT(*) as total_bilties,
        SUM(CASE WHEN COALESCE(payment_status, 'Unpaid') = 'Unpaid' THEN CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC) ELSE 0 END) as pending_amount,
        SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)) as total_amount
       FROM consignments WHERE ${conditions.join(' AND ')}
       GROUP BY consignor_name, consignor_code, branch_code
       HAVING SUM(CASE WHEN COALESCE(payment_status, 'Unpaid') = 'Unpaid' THEN CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC) ELSE 0 END) > 0
       ORDER BY pending_amount DESC`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/outstanding error:', err.message); res.status(503).json({ error: 'Outstanding balances are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

// ==========================================
// EXPENSES, CLAIMS, COMMISSIONS
// ==========================================
app.get('/api/expenses', authMiddleware, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const branchId = isAdmin ? await resolveAdminBranchId(req, res) : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : `WHERE branch_id = ${Number(branchId)}`;
    const result = await pool.query(`SELECT * FROM expenses ${branchCondition} ORDER BY expense_date DESC LIMIT 200`);
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/expenses error:', err.message); res.status(503).json({ error: 'Expenses are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/expenses', authMiddleware, async (req, res) => {
  try {
    const data = { ...req.body };
    if (req.user.role !== 'admin') data.branch_id = safeUserBranchId(req);
    else {
      const branchId = await resolveAdminBranchId(req, res, data);
      if (branchId === undefined) return;
      data.branch_id = branchId;
    }
    delete data.branch;
    const keys = Object.keys(data); const values = Object.values(data);
    const result = await pool.query(`INSERT INTO expenses (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/claims', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const result = await pool.query(
      `SELECT * FROM claims ${branch.sql ? `WHERE ${branch.sql}` : ''} ORDER BY id DESC`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/claims error:', err.message); res.status(503).json({ error: 'Claims are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/claims', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const data = { ...req.body, branch_id: branchId };
    const keys = Object.keys(data); const values = Object.values(data);
    const result = await pool.query(`INSERT INTO claims (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/claims/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const id = req.params.id; const data = { ...req.body }; delete data.id; delete data.created_at; delete data.branch_id;
    const keys = Object.keys(data); const values = Object.values(data);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', '); values.push(id);
    const branch = buildBranchCondition({ branchId }, values.length + 1);
    values.push(...branch.params);
    const result = await pool.query(
      `UPDATE claims SET ${setClause} WHERE id = $${keys.length + 1}${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING *`,
      values
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Claim not found.' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/commissions', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const result = await pool.query(
      `SELECT * FROM commissions ${branch.sql ? `WHERE ${branch.sql}` : ''} ORDER BY id DESC`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/commissions error:', err.message); res.status(503).json({ error: 'Commissions are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/commissions', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const data = { ...req.body, branch_id: branchId };
    const keys = Object.keys(data); const values = Object.values(data);
    const result = await pool.query(`INSERT INTO commissions (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// PARTIES, BILLS, MONEY RECEIPTS
// ==========================================
async function nextPartyMasterCode(db, table) {
  const codeColumn = table === 'parties' ? 'party_code' : 'customer_code';
  const result = await db.query(
    `SELECT COALESCE(MAX(SUBSTRING(${codeColumn} FROM '[0-9]+$')::BIGINT), 0) AS last_serial
     FROM ${table}
     WHERE ${codeColumn} ~* '^CUST-?[0-9]+$'`
  );
  const nextSerial = BigInt(result.rows[0]?.last_serial || 0) + 1n;
  return `CUST${nextSerial.toString().padStart(4, '0')}`;
}

async function backfillPartyMasterCodes(db, table) {
  const codeColumn = table === 'parties' ? 'party_code' : 'customer_code';
  const result = await db.query(
    `WITH serial AS (
       SELECT COALESCE(MAX(SUBSTRING(${codeColumn} FROM '[0-9]+$')::BIGINT), 0) AS last_serial
       FROM ${table}
       WHERE ${codeColumn} ~* '^CUST-?[0-9]+$'
     ),
     missing AS (
       SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS sequence
       FROM ${table}
       WHERE NULLIF(BTRIM(${codeColumn}), '') IS NULL
     )
     UPDATE ${table} AS master
     SET ${codeColumn} = 'CUST' || LPAD(
       (serial.last_serial + missing.sequence)::TEXT,
       GREATEST(4, LENGTH((serial.last_serial + missing.sequence)::TEXT)),
       '0'
     )
     FROM serial, missing
     WHERE master.id = missing.id`
  );
  return result.rowCount;
}

app.get('/api/parties', authMiddleware, async (req, res) => {
  let client;
  let transactionStarted = false;
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branchCondition = branchId === null
      ? ''
      : 'AND EXISTS (SELECT 1 FROM party_ledger ledger WHERE ledger.party_code = parties.party_code AND ledger.branch_id = $1)';
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(260627004)');
    await backfillPartyMasterCodes(client, 'parties');
    const result = await client.query(
      `SELECT * FROM parties
       WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(is_active, TRUE) = TRUE
         ${branchCondition}
       ORDER BY party_name`,
      branchId === null ? [] : [branchId]
    );
    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ data: result.rows.map(party => ({
      ...party,
      code: party.party_code,
      customer_code: party.party_code
    })) });
  }
  catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Party list rollback failed:', rollbackError.message); }
    }
    console.error('GET /api/parties error:', err.message);
    res.status(503).json({ error: 'Parties are temporarily unavailable.', details: err.message, code: err.code || null });
  } finally {
    if (client) client.release();
  }
});

app.post('/api/parties', authMiddleware, async (req, res) => {
  let client;
  let transactionStarted = false;
  try {
    const { party_name, address, gst_no, email, phone } = req.body;
    if (!String(party_name || '').trim()) return res.status(400).json({ error: 'Party name is required.' });
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(260627004)');
    const partyCode = String(req.body.party_code || req.body.customer_code || req.body.code || '').trim()
      || await nextPartyMasterCode(client, 'parties');
    const result = await client.query(
      `INSERT INTO parties (party_code, party_name, address, gst_no, email, phone)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT(party_code) DO UPDATE SET party_name=EXCLUDED.party_name,
         address=EXCLUDED.address, gst_no=EXCLUDED.gst_no
       RETURNING *`,
      [partyCode, party_name, address || '', gst_no || '', email || '', phone || '']
    );
    await client.query('COMMIT');
    transactionStarted = false;
    const party = result.rows[0];
    res.json({ success: true, data: { ...party, code: party.party_code, customer_code: party.party_code } });
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Party save rollback failed:', rollbackError.message); }
    }
    res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'Party code already exists.' : err.message });
  } finally {
    if (client) client.release();
  }
});

app.delete('/api/parties/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE parties SET is_deleted = TRUE, deleted_at = NOW(), is_active = FALSE
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE RETURNING id`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Party not found.' });
    return res.json({ success: true, id: result.rows[0].id });
  } catch (error) {
    console.error('DELETE /api/parties error:', error.message);
    return res.status(500).json({ error: 'Unable to archive the party.' });
  }
});

function caMonthRange(monthKey) {
  const match = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return {
    monthKey: `${match[1]}-${match[2]}`,
    startDate: `${match[1]}-${match[2]}-01`,
    endDate: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  };
}

function caCityFromAddress(address) {
  const parts = String(address || '')
    .split(/[,\n]/)
    .map(part => part.replace(/\bGST\s*:\s*[A-Z0-9]+\b/gi, '').trim())
    .filter(Boolean);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const city = parts[index]
      .replace(/\b\d{6}\b/g, '')
      .replace(/\b(india|maharashtra|gujarat|rajasthan)\b/gi, '')
      .trim()
      .replace(/^[\s-]+|[\s-]+$/g, '');
    if (city && !/^\d+$/.test(city)) return city;
  }
  return '';
}

function caPartyLabel(name, address, fallback) {
  const source = String(name || '').trim()
    ? String(name).trim()
    : String(fallback || '').split(/\r?\n/)[0].split(',')[0].trim();
  const normalizedName = source.replace(/\bGST\s*:\s*[A-Z0-9]+\b/gi, '').trim().toUpperCase();
  if (!normalizedName) return '';
  const city = caCityFromAddress(address) || caCityFromAddress(fallback);
  return city ? `${normalizedName} - ${city}` : normalizedName;
}

function caBranchLabel(value) {
  const branch = String(value || '').trim();
  const normalized = branch.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized.includes('ahmedabad') || normalized === 'ahm' || normalized === 'ahmd') return 'AHMEDABAD';
  if (normalized.includes('pune') || normalized === 'pun' || normalized === 'admin' || normalized === 'punadmin') return 'PUNE';
  return branch.toUpperCase();
}

function caAmount(value) {
  const parsed = typeof value === 'number'
    ? value
    : Number.parseFloat(String(value ?? '').replace(/,/g, '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeCaGstin(value) {
  return String(value || '').trim().replace(/^GST\s*:\s*/i, '').replace(/\s/g, '').toUpperCase();
}

function caGstinError(value) {
  const rawGstin = String(value || '').trim().replace(/^GST\s*:\s*/i, '');
  if (!rawGstin) return 'GST No. khali hai.';
  if (/\s/.test(rawGstin)) return 'GST No. ke andar extra space hai; spaces hataiye.';
  const gstin = rawGstin.toUpperCase();
  if (gstin.length !== 15) return `GST No. 15 character ka hona chahiye; abhi ${gstin.length} character hain.`;
  if (!/^(0[1-9]|[12][0-9]|3[0-8]|97)$/.test(gstin.slice(0, 2))) {
    return 'GST No. ke pehle 2 digit valid state code nahi hain.';
  }
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(gstin.slice(2, 12))) {
    return 'GST No. ke PAN wale 10 character ka format galat hai.';
  }
  if (!/^[1-9A-Z]$/.test(gstin[12])) return 'GST No. ka 13va character entity code galat hai.';
  if (gstin[13] !== 'Z') return 'GST No. ka 14va character Z hona chahiye.';
  if (!/^[0-9A-Z]$/.test(gstin[14])) return 'GST No. ka aakhri checksum character galat hai.';
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let factor = 2;
  let sum = 0;
  for (let index = 13; index >= 0; index -= 1) {
    const product = alphabet.indexOf(gstin[index]) * factor;
    sum += Math.floor(product / 36) + (product % 36);
    factor = factor === 2 ? 1 : 2;
  }
  const checksum = alphabet[(36 - (sum % 36)) % 36];
  if (gstin[14] !== checksum) {
    return `GST checksum match nahi hai: aakhri character ${gstin[14]} hai; expected ${checksum} hai.`;
  }
  return '';
}

async function loadCaMonthBills(queryable, range, forUpdate = false, page = null) {
  const values = [range.startDate, range.endDate];
  let pendingFilter = '';
  let pageCte = '';
  let pageFilter = '';
  let pageLimit = '';
  if (page) {
    values.push(range.monthKey);
    pendingFilter = `AND NOT EXISTS (
      SELECT 1 FROM ca_sheet_export_bills locked
      WHERE locked.bill_id = b.id AND locked.month_key = $3
    )`;
    pageCte = `WITH page_bill_ids AS (
      SELECT DISTINCT ON (COALESCE(NULLIF(UPPER(TRIM(b.bill_no)), ''), 'ID:' || b.id::TEXT)) b.id
      FROM bill_book b
      WHERE b.bill_date >= $1::DATE AND b.bill_date <= $2::DATE
        AND COALESCE(b.is_deleted, FALSE) = FALSE
        ${pendingFilter}
      ORDER BY COALESCE(NULLIF(UPPER(TRIM(b.bill_no)), ''), 'ID:' || b.id::TEXT), b.bill_date ASC, b.id ASC
    )`;
    pageFilter = 'AND b.id IN (SELECT id FROM page_bill_ids)';
    values.push(page.limit, page.offset);
    pageLimit = `LIMIT $${values.length - 1} OFFSET $${values.length}`;
  }
  const result = await queryable.query(
    `${pageCte}
     SELECT b.*, COALESCE(br.branch_name, b.branch_code, '') AS ca_branch_name,
       ca_override.bilty_no AS ca_override_bilty_no,
       ca_override.party_gst AS ca_override_party_gst,
       linked.bilty_no, COALESCE(linked.consignment_rows, '[]'::json) AS consignment_rows,
       COALESCE(direct_c.lr_no, '') AS direct_lr_no,
       direct_c.consignor_name AS direct_consignor_name,
       direct_c.consignor_address AS direct_consignor_address,
       direct_c.consignee_name AS direct_consignee_name,
       direct_c.consignee_address AS direct_consignee_address
     FROM bill_book b
     LEFT JOIN branches br ON br.id = b.branch_id
     LEFT JOIN consignments direct_c ON direct_c.id = b.bilty_id
     LEFT JOIN ca_bill_manual_overrides ca_override ON ca_override.bill_id = b.id
     LEFT JOIN LATERAL (
       SELECT STRING_AGG(DISTINCT linked_lr.lr_no, ', ' ORDER BY linked_lr.lr_no) AS bilty_no,
         JSON_AGG(JSON_BUILD_OBJECT(
           'lr_no', linked_lr.lr_no,
           'consignor_name', linked_lr.consignor_name,
           'consignor_address', linked_lr.consignor_address,
           'consignee_name', linked_lr.consignee_name,
           'consignee_address', linked_lr.consignee_address
         ) ORDER BY linked_lr.sort_id) AS consignment_rows
       FROM (
         SELECT DISTINCT ON (c.lr_no) c.lr_no, c.consignor_name, c.consignor_address,
           c.consignee_name, c.consignee_address, bi.id AS sort_id
         FROM bill_items bi
         JOIN consignments c ON c.lr_no = bi.lr_no AND COALESCE(c.is_deleted, FALSE) = FALSE
         WHERE bi.bill_id = b.id AND COALESCE(bi.is_deleted, FALSE) = FALSE
         ORDER BY c.lr_no, bi.id
       ) linked_lr
     ) linked ON TRUE
     WHERE b.bill_date >= $1::DATE AND b.bill_date <= $2::DATE
       AND COALESCE(b.is_deleted, FALSE) = FALSE
       ${pendingFilter}
       ${pageFilter}
     ORDER BY b.bill_date ASC, b.id ASC ${pageLimit}${forUpdate ? ' FOR UPDATE OF b' : ''}`,
    values
  );
  return result.rows.map(bill => {
    const consignments = Array.isArray(bill.consignment_rows) ? bill.consignment_rows : [];
    const consignorLabel = bill.consignor_name
      ? caPartyLabel(bill.consignor_name, consignments[0]?.consignor_address || bill.direct_consignor_address, bill.from_name)
      : [...new Set(consignments.map(row => caPartyLabel(row.consignor_name, row.consignor_address, bill.from_name)).filter(Boolean))].join(', ')
        || caPartyLabel(bill.direct_consignor_name, bill.direct_consignor_address, bill.from_name);
    const consigneeLabel = bill.consignee_name
      ? caPartyLabel(bill.consignee_name, consignments[0]?.consignee_address || bill.direct_consignee_address, bill.to_name)
      : [...new Set(consignments.map(row => caPartyLabel(row.consignee_name, row.consignee_address, bill.to_name)).filter(Boolean))].join(', ')
        || caPartyLabel(bill.direct_consignee_name, bill.direct_consignee_address, bill.to_name);
    const grandTotal = caAmount(bill.grand_total) || caAmount(bill.total_amount);
    const taxableAmount = caAmount(bill.trip_subtotal)
      || caAmount(bill.amount)
      || Math.max(grandTotal - caAmount(bill.gst_amount), 0);
    const partyGstSource = String(bill.ca_override_party_gst ?? bill.party_gst ?? '');
    return {
      id: bill.id,
      bill_no: String(bill.bill_no || '').trim(),
      bill_date: bill.bill_date,
      branch: caBranchLabel(bill.ca_branch_name),
      party_name: String(bill.party_name || '').trim().toUpperCase(),
      party_gst_source: partyGstSource,
      party_gst: normalizeCaGstin(partyGstSource),
      party_gst_error: caGstinError(partyGstSource),
      po_no: bill.po_no || '',
      vehicle_no: bill.vehicle_no || '',
      bilty_no: bill.ca_override_bilty_no || bill.bilty_no || bill.lr_nos || bill.direct_lr_no || '',
      consignor_label: consignorLabel,
      consignee_label: consigneeLabel,
      taxable_amount: taxableAmount,
      grand_total: grandTotal,
      advance_received: caAmount(bill.advance_received)
    };
  });
}

async function loadCaMonthValidationBills(queryable, range) {
  const result = await queryable.query(
    `SELECT b.id, b.bill_no, b.vehicle_no, b.party_gst,
       ca_override.party_gst AS ca_override_party_gst,
       COALESCE(NULLIF(TRIM(ca_override.bilty_no), ''), NULLIF(linked.bilty_no, ''), NULLIF(TRIM(b.lr_nos), ''), direct_c.lr_no, '') AS bilty_no
     FROM bill_book b
     LEFT JOIN consignments direct_c ON direct_c.id = b.bilty_id
     LEFT JOIN ca_bill_manual_overrides ca_override ON ca_override.bill_id = b.id
     LEFT JOIN LATERAL (
       SELECT STRING_AGG(DISTINCT linked_lr.lr_no, ', ' ORDER BY linked_lr.lr_no) AS bilty_no
       FROM (
         SELECT DISTINCT ON (c.lr_no) c.lr_no
         FROM bill_items bi
         JOIN consignments c ON c.lr_no = bi.lr_no AND COALESCE(c.is_deleted, FALSE) = FALSE
         WHERE bi.bill_id = b.id AND COALESCE(bi.is_deleted, FALSE) = FALSE
         ORDER BY c.lr_no, bi.id
       ) linked_lr
     ) linked ON TRUE
     WHERE b.bill_date >= $1::DATE AND b.bill_date <= $2::DATE
       AND COALESCE(b.is_deleted, FALSE) = FALSE
       AND NOT EXISTS (
         SELECT 1 FROM ca_sheet_export_bills locked
         WHERE locked.bill_id = b.id AND locked.month_key = $3
       )
     ORDER BY b.bill_date ASC, b.id ASC`,
    [range.startDate, range.endDate, range.monthKey]
  );
  return result.rows.map(bill => {
    const partyGstSource = String(bill.ca_override_party_gst ?? bill.party_gst ?? '');
    return {
      ...bill,
      bill_no: String(bill.bill_no || '').trim(),
      party_gst_source: partyGstSource,
      party_gst: normalizeCaGstin(partyGstSource),
      party_gst_error: caGstinError(partyGstSource)
    };
  });
}

async function findCaDuplicateBillNos(queryable, bills) {
  const numbers = [...new Set(bills.map(bill => String(bill.bill_no || '').trim().toUpperCase()).filter(Boolean))];
  if (!numbers.length) return new Set();
  const result = await queryable.query(
    `SELECT UPPER(TRIM(bill_no)) AS normalized_bill_no
     FROM bill_book
     WHERE COALESCE(is_deleted, FALSE) = FALSE AND UPPER(TRIM(bill_no)) = ANY($1::TEXT[])
     GROUP BY UPPER(TRIM(bill_no)) HAVING COUNT(*) > 1`,
    [numbers]
  );
  return new Set(result.rows.map(row => row.normalized_bill_no));
}

function getCaSheetIssues(bills, duplicateBillNos = new Set()) {
  const counts = new Map();
  for (const bill of bills) {
    const normalized = String(bill.bill_no || '').trim().toUpperCase();
    if (normalized) counts.set(normalized, (counts.get(normalized) || 0) + 1);
  }
  const issues = [];
  for (const bill of bills) {
    const billNo = bill.bill_no || '(Bill No. missing)';
    const normalizedBillNo = String(bill.bill_no || '').trim().toUpperCase();
    const addIssue = (field, message) => issues.push({
      bill_id: bill.id,
      bill_no: billNo,
      field,
      message,
      ...(field === 'Bilty No. (LR No.)' ? { current_value: bill.bilty_no || '' } : {}),
      ...(field === 'Bill To Party GST No.' ? { current_value: bill.party_gst_source ?? bill.party_gst ?? '' } : {})
    });
    if (!bill.bill_no) addIssue('Bill No.', 'Bill No. khali hai');
    if (bill.bill_no && (counts.get(normalizedBillNo) > 1 || duplicateBillNos.has(normalizedBillNo))) {
      addIssue('Bill No.', 'Ye Bill pehle se add hai');
    }
    if (!String(bill.vehicle_no || '').trim()) addIssue('Vehicle No.', 'Vehicle No. khali hai.');
    if (!String(bill.bilty_no || '').trim()) addIssue('Bilty No. (LR No.)', 'Bilty No. khali hai.');
    const gstError = bill.party_gst_error || caGstinError(bill.party_gst_source ?? bill.party_gst);
    if (gstError) addIssue('Bill To Party GST No.', gstError);
  }
  return issues;
}

function requireCaAdmin(req, res) {
  if (String(req.user?.role || '').toLowerCase() !== 'admin') {
    res.status(403).json({ error: 'Only admins can generate Bills for CA.' });
    return false;
  }
  return true;
}

app.get('/api/ca-sheets/:month', authMiddleware, async (req, res) => {
  if (!requireCaAdmin(req, res)) return;
  const range = caMonthRange(req.params.month);
  if (!range) return res.status(400).json({ error: 'Month must be in YYYY-MM format.' });
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const requestedOffset = Number.parseInt(req.query.offset, 10);
  const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 50) : 50;
  const offset = Number.isSafeInteger(requestedOffset) && requestedOffset >= 0 ? requestedOffset : 0;
  try {
    const [bills, validationBills, pendingCountResult, exportSummary] = await Promise.all([
      loadCaMonthBills(pool, range, false, { limit, offset }),
      loadCaMonthValidationBills(pool, range),
      pool.query(
        `SELECT COUNT(DISTINCT COALESCE(NULLIF(UPPER(TRIM(b.bill_no)), ''), 'ID:' || b.id::TEXT))::int AS total
         FROM bill_book b
         WHERE b.bill_date >= $1::DATE AND b.bill_date <= $2::DATE
           AND COALESCE(b.is_deleted, FALSE) = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM ca_sheet_export_bills locked
             WHERE locked.bill_id = b.id AND locked.month_key = $3
           )`,
        [range.startDate, range.endDate, range.monthKey]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS generated_count, MAX(generated_at) AS last_generated_at,
           (SELECT COUNT(*)::int FROM ca_sheet_export_bills WHERE month_key = $1) AS exported_count
         FROM ca_sheet_exports WHERE month_key = $1`,
        [range.monthKey]
      )
    ]);
    const duplicateBillNos = await findCaDuplicateBillNos(pool, validationBills);
    const pendingNumbers = validationBills.map(bill => bill.bill_no.toUpperCase()).filter(Boolean);
    const globalLocks = pendingNumbers.length
      ? await pool.query(
        `SELECT normalized_bill_no FROM ca_sheet_export_bills WHERE normalized_bill_no = ANY($1::TEXT[])`,
        [pendingNumbers]
      )
      : { rows: [] };
    const lockedNumbers = new Set(globalLocks.rows.map(row => row.normalized_bill_no));
    const issues = getCaSheetIssues(validationBills, duplicateBillNos);
    for (const bill of validationBills) {
      if (lockedNumbers.has(bill.bill_no.toUpperCase())) {
        issues.push({ bill_id: bill.id, bill_no: bill.bill_no, field: 'Bill No.', message: 'Ye Bill pehle se add hai' });
      }
    }
    const uniqueIssues = [...new Map(
      issues.map(issue => [`${issue.bill_no}\u0000${issue.field}\u0000${issue.message}`, issue])
    ).values()];
    const total = Number(pendingCountResult.rows[0]?.total || 0);
    res.json({
      month: range.monthKey,
      start_date: range.startDate,
      end_date: range.endDate,
      bills,
      issues: uniqueIssues,
      generated_count: exportSummary.rows[0]?.generated_count || 0,
      last_generated_at: exportSummary.rows[0]?.last_generated_at || null,
      exported_count: Number(exportSummary.rows[0]?.exported_count || 0),
      total_bills: total,
      offset,
      limit,
      has_more: offset + bills.length < total,
      can_generate: total > 0 && uniqueIssues.length === 0
    });
  } catch (error) {
    console.error('GET /api/ca-sheets/:month error:', error.message);
    res.status(500).json({ error: 'Unable to load the CA sheet preview.' });
  }
});

app.put('/api/ca-sheets/:month/bills/:id/manual-fields', authMiddleware, async (req, res) => {
  if (!requireCaAdmin(req, res)) return;
  const range = caMonthRange(req.params.month);
  if (!range) return res.status(400).json({ error: 'Month must be in YYYY-MM format.' });
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Bill ID galat hai.' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const hasBiltyNo = Object.hasOwn(body, 'bilty_no');
  const hasGstin = Object.hasOwn(body, 'party_gst');
  if (!hasBiltyNo && !hasGstin) return res.status(400).json({ error: 'Bilty No. ya GST No. enter karein.' });
  const biltyNo = hasBiltyNo ? String(body.bilty_no || '').trim() : null;
  if (hasBiltyNo && !biltyNo) return res.status(400).json({ error: 'Bilty No. khali nahi ho sakta.' });
  const gstinInput = hasGstin ? String(body.party_gst || '') : null;
  const gstinError = hasGstin ? caGstinError(gstinInput) : '';
  if (gstinError) return res.status(400).json({ error: gstinError });
  const gstin = hasGstin ? normalizeCaGstin(gstinInput) : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ca-sheet-bill-locks']);
    const bill = await client.query(
      `SELECT id FROM bill_book
       WHERE id = $1 AND bill_date >= $2::DATE AND bill_date <= $3::DATE
         AND COALESCE(is_deleted, FALSE) = FALSE FOR UPDATE`,
      [req.params.id, range.startDate, range.endDate]
    );
    if (!bill.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Is mahine ka active Bill nahi mila.' });
    }
    const locked = await client.query('SELECT 1 FROM ca_sheet_export_bills WHERE bill_id = $1', [bill.rows[0].id]);
    if (locked.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Yeh Bill CA sheet mein lock ho chuka hai; override edit nahi ho sakta.' });
    }
    await client.query(
      `INSERT INTO ca_bill_manual_overrides (bill_id, bilty_no, party_gst, updated_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (bill_id) DO UPDATE SET
         bilty_no = COALESCE(EXCLUDED.bilty_no, ca_bill_manual_overrides.bilty_no),
         party_gst = COALESCE(EXCLUDED.party_gst, ca_bill_manual_overrides.party_gst),
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [bill.rows[0].id, biltyNo, gstin, req.user.username || null]
    );
    await client.query('COMMIT');
    res.json({ success: true, message: 'Manual CA field save hua; original Bill record unchanged hai.' });
  } catch (error) {
    await client.query('ROLLBACK').catch(rollbackError => console.error('Manual CA field rollback failed:', rollbackError.message));
    console.error('PUT /api/ca-sheets/:month/bills/:id/manual-fields error:', error.message);
    res.status(500).json({ error: 'Manual CA field save nahi ho paya.' });
  } finally {
    client.release();
  }
});

app.get('/api/ca-sheets/:month/latest', authMiddleware, async (req, res) => {
  if (!requireCaAdmin(req, res)) return;
  const range = caMonthRange(req.params.month);
  if (!range) return res.status(400).json({ error: 'Month must be in YYYY-MM format.' });
  try {
    const result = await pool.query(
      `SELECT id, generated_at, snapshot FROM ca_sheet_exports
       WHERE month_key = $1 ORDER BY generated_at DESC, id DESC LIMIT 1`,
      [range.monthKey]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Is mahine ki koi generated sheet nahi mili.' });
    res.json({
      month: range.monthKey,
      export_id: result.rows[0].id,
      generated_at: result.rows[0].generated_at,
      bills: result.rows[0].snapshot
    });
  } catch (error) {
    console.error('GET /api/ca-sheets/:month/latest error:', error.message);
    res.status(500).json({ error: 'Unable to load the last generated CA sheet.' });
  }
});

app.post('/api/ca-sheets/:month/generate', authMiddleware, async (req, res) => {
  if (!requireCaAdmin(req, res)) return;
  const range = caMonthRange(req.params.month);
  if (!range) return res.status(400).json({ error: 'Month must be in YYYY-MM format.' });
  const mode = ['strict', 'skip_incomplete', 'include_incomplete'].includes(req.body?.mode)
    ? req.body.mode
    : 'strict';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ca-sheet-bill-locks']);
    const allBills = await loadCaMonthBills(client, range, true);
    const lockedResult = await client.query(
      `SELECT bill_id, normalized_bill_no FROM ca_sheet_export_bills WHERE month_key = $1`,
      [range.monthKey]
    );
    const lockedBillIds = new Set(lockedResult.rows.map(row => String(row.bill_id)));
    const pendingBills = allBills.filter(bill => !lockedBillIds.has(String(bill.id)));
    const duplicateBillNos = await findCaDuplicateBillNos(client, pendingBills);
    const issues = getCaSheetIssues(pendingBills, duplicateBillNos);
    const duplicateIssues = issues.filter(issue => issue.field === 'Bill No.' && issue.message === 'Ye Bill pehle se add hai');
    if (duplicateIssues.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ye Bill pehle se add hai', issues: duplicateIssues });
    }
    let selectedBills = pendingBills;
    if (mode === 'strict' && issues.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Incomplete bills ke liye skip ya include option chunein.', issues });
    }
    if (mode === 'skip_incomplete') {
      const incompleteBillIds = new Set(issues.map(issue => String(issue.bill_id)));
      selectedBills = pendingBills.filter(bill => !incompleteBillIds.has(String(bill.id)));
    }
    if (mode === 'include_incomplete' && issues.some(issue => issue.field === 'Bill No.')) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Bill No. khali hai ya duplicate hai; is bill ko safe tareeke se lock nahi kiya ja sakta.',
        issues: issues.filter(issue => issue.field === 'Bill No.')
      });
    }
    if (!selectedBills.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Chune gaye option mein export karne ke liye koi bill nahi bacha.' });
    }

    const selectedIds = new Set(selectedBills.map(bill => String(bill.id)));
    const skippedBillNos = pendingBills
      .filter(bill => !selectedIds.has(String(bill.id)))
      .map(bill => bill.bill_no || '(Bill No. missing)');
    const issuesByBillId = new Map();
    for (const issue of issues) {
      const billIssues = issuesByBillId.get(String(issue.bill_id)) || [];
      billIssues.push(issue);
      issuesByBillId.set(String(issue.bill_id), billIssues);
    }
    const bills = selectedBills.map(bill => {
      if (mode !== 'include_incomplete') return bill;
      const billIssues = issuesByBillId.get(String(bill.id)) || [];
      const biltyMissing = billIssues.some(issue => issue.field === 'Bilty No. (LR No.)');
      const gstIssue = billIssues.find(issue => issue.field === 'Bill To Party GST No.');
      const vehicleMissing = billIssues.some(issue => issue.field === 'Vehicle No.');
      return {
        ...bill,
        vehicle_no: vehicleMissing ? 'VEHICLE NO NAHI HAI' : bill.vehicle_no,
        bilty_no: biltyMissing ? 'BILTY NAHI HAI' : bill.bilty_no,
        party_gst: gstIssue ? 'GST GALAT HAI' : bill.party_gst,
        party_gst_error: gstIssue?.message || bill.party_gst_error
      };
    });
    const exportedNumbers = await client.query(
      `SELECT normalized_bill_no FROM ca_sheet_export_bills WHERE normalized_bill_no = ANY($1::TEXT[])`,
      [bills.map(bill => bill.bill_no.toUpperCase())]
    );
    if (exportedNumbers.rows.length) {
      const duplicates = new Set(exportedNumbers.rows.map(row => row.normalized_bill_no));
      const duplicateIssues = bills
        .filter(bill => duplicates.has(bill.bill_no.toUpperCase()))
        .map(bill => ({ bill_no: bill.bill_no, field: 'Bill No.', message: 'Ye Bill pehle se add hai' }));
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ye Bill pehle se add hai', issues: duplicateIssues });
    }

    const exportResult = await client.query(
      `INSERT INTO ca_sheet_exports (month_key, generated_by, snapshot)
       VALUES ($1, $2, $3::JSONB) RETURNING id, generated_at`,
      [range.monthKey, req.user.username || null, JSON.stringify(bills)]
    );
    const exportId = exportResult.rows[0].id;
    for (const bill of bills) {
      await client.query(
        `INSERT INTO ca_sheet_export_bills (bill_id, normalized_bill_no, export_id, month_key, bill_no)
         VALUES ($1, $2, $3, $4, $5)`,
        [bill.id, bill.bill_no.toUpperCase(), exportId, range.monthKey, bill.bill_no]
      );
    }
    await client.query('COMMIT');
    res.json({
      success: true,
      month: range.monthKey,
      generated_at: exportResult.rows[0].generated_at,
      included_count: bills.length,
      skipped_bill_nos: skippedBillNos,
      bills
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(rollbackError => console.error('CA sheet transaction rollback failed:', rollbackError.message));
    console.error('POST /api/ca-sheets/:month/generate error:', error.message);
    if (error.code === '23505') return res.status(409).json({ error: 'Ye Bill pehle se add hai' });
    res.status(500).json({ error: 'Unable to generate the CA sheet.' });
  } finally {
    client.release();
  }
});

app.get(['/api/bills', '/api/bill-list'], authMiddleware, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    let scope = resolveDashboardBranch(req);
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const paginationRequested = req.query.limit !== undefined || req.query.offset !== undefined;
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const requestedOffset = Number.parseInt(req.query.offset, 10);
    const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, 100)
      : paginationRequested ? 50 : null;
    const offset = Number.isSafeInteger(requestedOffset) && requestedOffset >= 0
      ? requestedOffset
      : 0;
    const search = String(req.query.search || '').trim().slice(0, 200);
    const selectedBranch = String(req.query.branch ?? req.query.branch_id ?? '').trim();
    if (isAdmin && selectedBranch && !ALL_BRANCH_VALUES.has(selectedBranch.toLowerCase())) {
      const branchResult = await pool.query(
        `SELECT id, branch_code FROM branches
         WHERE (LOWER(COALESCE(url_slug, '')) = LOWER($1)
            OR LOWER(COALESCE(branch_code, '')) = LOWER($1)
            OR id::TEXT = $1)
           AND COALESCE(is_active, TRUE) = TRUE
         LIMIT 1`,
        [selectedBranch]
      );
      if (!branchResult.rows[0]) return res.status(404).json({ error: 'The selected branch was not found.' });
      scope = {
        branchId: Number(branchResult.rows[0].id),
        branchCode: branchResult.rows[0].branch_code || null
      };
    }
    const branch = buildBranchCondition(scope);
    const conditions = ['COALESCE(is_deleted, FALSE) = FALSE'];
    if (branch.sql) conditions.push(branch.sql);
    const params = [...branch.params];
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(bill_no ILIKE $${params.length} OR party_name ILIKE $${params.length})`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM bill_book ${where}`,
      params
    );
    const total = countResult.rows[0]?.total || 0;
    const pageParams = [...params];
    if (paginationRequested) pageParams.push(limit, offset);
    const result = await pool.query(
      `SELECT * FROM bill_book ${where} ORDER BY id DESC${
        paginationRequested ? ` LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}` : ''
      }`,
      pageParams
    );
    console.info(`Found ${total} bills in bill_book; returning ${result.rows.length}`);
    res.json({
      data: result.rows,
      total,
      limit: limit || result.rows.length,
      offset,
      hasMore: paginationRequested && offset + result.rows.length < total
    });
  } catch (err) {
    console.error('GET bill list error:', err.message);
    res.status(503).json({
      error: 'Bills are temporarily unavailable because the database could not be queried.',
      details: err.message,
      code: err.code || null
    });
  }
});

app.get('/api/bills/last-serial', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) return res.json({ lastSerial: 0, fallback: true, branch_required: true });
    const next = await getBranchDocumentNumber(pool, branchId, 'bill');
    const serial = next.number.match(/(\d+)$/);
    res.json({ lastSerial: serial ? Number(serial[1]) - 1 : 0, branch_id: branchId });
  } catch (err) {
    console.error('Bill serial query failed; returning the first serial as a fallback:', err.message);
    res.json({ lastSerial: 0, fallback: true });
  }
});

app.get('/api/bills/:identifier', authMiddleware, async (req, res) => {
  try {
    const { identifier } = req.params;
    const isNumeric = /^\d+$/.test(identifier);
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const params = branchId === null ? [identifier] : [identifier, branchId];
    const query = isNumeric
      ? `SELECT * FROM bill_book WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition}`
      : `SELECT * FROM bill_book WHERE bill_no = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition}`;
    const result = await pool.query(query, params);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Bill not found' });
    const bill = result.rows[0];
    const itemsResult = await pool.query(`SELECT * FROM bill_items WHERE bill_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE`, [bill.id]);
    res.json({ ...bill, items: itemsResult.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

const billFields = [
  'bill_no', 'bill_date', 'branch_id', 'branch_code', 'party_name', 'party_code', 'party_gst', 'party_address',
  'from_name', 'to_name', 'consignor_name', 'consignee_name', 'vehicle_no', 'po_no', 'lr_nos', 'amount',
  'gst_amount', 'total_amount', 'grand_total', 'advance_received', 'balance_due', 'net_balance',
  'trip_subtotal', 'gst_percent', 'invoice_no', 'invoice_date', 'amount_in_words', 'payment_mode',
  'payment_details', 'remarks', 'status', 'payment_status', 'created_by'
];
function normalizeBillPartyFields(bill) {
  if (typeof bill.party_name === 'string') bill.party_name = bill.party_name.trim().toUpperCase();
  if (typeof bill.party_gst === 'string') bill.party_gst = normalizeCaGstin(bill.party_gst);
  return bill;
}
const validateBill = [
  body('party_name').trim().notEmpty().withMessage('Party name is required'),
  body('bill_date').optional({ checkFalsy: true }).isISO8601().withMessage('Bill date must be a valid date'),
  body('items').optional().isArray().withMessage('Items must be an array')
];
const checkBillValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg, details: errors.array() });
  next();
};
const insertBillItems = async (client, billId, items) => {
  for (const item of items) {
    await client.query(
      `INSERT INTO bill_items (bill_id, trip_date, lr_no, invoice_no, from_name, to_name, weight_mt, packages, freight, loading, unloading, other_charges, total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [billId, item.trip_date || null, item.lr_no || null, item.invoice_no || null, item.from_name || null, item.to_name || null,
        Number(item.weight_mt) || 0, parseInt(item.packages, 10) || 0, Number(item.freight) || 0,
        Number(item.loading) || 0, Number(item.unloading) || 0, Number(item.other_charges) || 0,
        Number(item.total) || 0]
    );
  }
};

app.post('/api/bills', authMiddleware, validateBill, checkBillValidation, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const bill = normalizeBillPartyFields(Object.fromEntries(Object.entries(req.body).filter(([key]) => billFields.includes(key))));
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (req.user.role !== 'admin') {
      bill.branch_id = safeUserBranchId(req);
      if (!bill.branch_id) throw new Error('Your account is not assigned to a branch.');
    } else {
      const selectedBranchId = await resolveAdminBranchId(req, res, req.body);
      if (selectedBranchId === undefined) return;
      if (!selectedBranchId) return res.status(400).json({ error: 'Select a branch before creating a Bill.' });
      bill.branch_id = selectedBranchId;
    }
    if (!bill.branch_code) {
      const branchResult = await client.query('SELECT branch_code FROM branches WHERE id = $1', [bill.branch_id]);
      bill.branch_code = branchResult.rows[0]?.branch_code || null;
    }
    if (!bill.bill_date) bill.bill_date = new Date().toISOString().split('T')[0];
    if (!bill.status) bill.status = 'Pending';
    if (!bill.payment_status) bill.payment_status = 'Unpaid';
    bill.created_by = req.user.username;
    if (typeof bill.bill_no === 'string') bill.bill_no = bill.bill_no.trim();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`document-series:${bill.branch_id}:bill`]);
    if (!bill.bill_no) {
      bill.bill_no = (await getBranchDocumentNumber(client, bill.branch_id, 'bill')).number;
    }
    bill.bilty_id = null;
    if (items.length === 1 && items[0].lr_no && items[0].invoice_no) {
      const biltyResult = await client.query(
        `SELECT id
         FROM consignments
         WHERE lr_no = $1
           AND invoice_no = $2
           AND COALESCE(is_deleted, FALSE) = FALSE
         ORDER BY id
         LIMIT 2`,
        [items[0].lr_no, items[0].invoice_no]
      );
      if (biltyResult.rows.length === 1) bill.bilty_id = biltyResult.rows[0].id;
    }
    const fields = Object.keys(bill);
    const values = Object.values(bill);
    const result = await client.query(`INSERT INTO bill_book (${fields.join(', ')}) VALUES (${fields.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    await insertBillItems(client, result.rows[0].id, items);
    await recordBillDocumentSeriesUsage(client, bill.branch_id, result.rows[0].bill_no);
    await useStock(client, 'bill_book', result.rows[0].bill_no, req.user.username, bill.branch_id);
    await client.query('COMMIT');
    res.status(201).json({ ...result.rows[0], items });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch((rollbackError) => console.error('Bill transaction rollback failed:', rollbackError.message));
    console.error('POST /api/bills error:', err.message);
    res.status(err.message === 'Your account is not assigned to a branch.' ? 403 : 500)
      .json({ error: err.message });
  } finally { client?.release(); }
});

app.post('/api/bills/:id/payment-received', authMiddleware, async (req, res) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'manager'].includes(role)) {
    return res.status(403).json({ error: 'Only admins and managers can record bill payments.' });
  }
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const result = await pool.query(
      `UPDATE bill_book
       SET payment_status = 'Received', payment_received_date = CURRENT_DATE
       WHERE id = $1
         AND COALESCE(is_deleted, FALSE) = FALSE
         AND COALESCE(payment_status, '') <> 'Received'
         ${branchCondition}
       RETURNING *`,
      params
    );
    if (result.rows.length > 0) return res.json(result.rows[0]);

    const existing = await pool.query(
      `SELECT * FROM bill_book
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE
         ${branchCondition}`,
      params
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Bill not found' });
    if (existing.rows[0].payment_status !== 'Received') {
      return res.status(409).json({ error: 'Bill payment status could not be updated.' });
    }
    return res.json(existing.rows[0]);
  } catch (error) {
    console.error('POST /api/bills/:id/payment-received error:', error.message);
    return res.status(500).json({ error: 'Unable to record the bill payment received.' });
  }
});

app.post('/api/bills/:id/clear', authMiddleware, async (req, res) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'manager', 'branch', 'branch_user'].includes(role)) {
    return res.status(403).json({ error: 'You are not allowed to clear bills.' });
  }

  const client = await pool.connect();
  try {
    const scope = await resolveDashboardBranch(req, res);
    if (!scope) return;
    if (scope.forbidden) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branch = buildBranchCondition(scope, 2);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid bill.' });
    }
    const amount = Number(req.body?.amount_received);
    const paymentDate = String(req.body?.payment_date || '').trim();
    const paymentMode = String(req.body?.payment_mode || '').trim();
    const remark = String(req.body?.remark || '').trim();
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'Amount Received must be greater than zero.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) return res.status(400).json({ error: 'Valid Payment Date is required.' });
    if (!['Cash', 'Bank', 'UPI', 'Cheque'].includes(paymentMode)) return res.status(400).json({ error: 'Invalid Payment Mode.' });

    await client.query('BEGIN');
    const billResult = await client.query(
      `SELECT * FROM bill_book
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE
       ${scope.branchId ? 'AND branch_id = $2' : ''}
       FOR UPDATE`,
      scope.branchId ? [id, scope.branchId] : [id]
    );
    if (billResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found.' });
    }
    const bill = billResult.rows[0];
    const total = Number(bill.grand_total || bill.total_amount || 0);
    const currentPending = Number(bill.net_balance ?? bill.balance_due ?? total);
    if (amount > currentPending + 0.005) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Amount Received cannot exceed Pending amount ₹${currentPending.toLocaleString('en-IN')}.` });
    }
    const nextPending = Math.max(0, currentPending - amount);
    const nextAdvance = Number(bill.advance_received || 0) + amount;
    const paid = nextPending <= 0.005;

    await client.query(
      `UPDATE bill_book
       SET advance_received = $1,
           balance_due = $2,
           net_balance = $2,
           payment_status = $3,
           status = $3,
           payment_received_date = CASE WHEN $4 THEN $5::DATE ELSE payment_received_date END,
           updated_at = NOW()
       WHERE id = $6`,
      [nextAdvance, nextPending, paid ? 'Paid' : 'Partial', paid, paymentDate, id]
    );

    const branchResult = await client.query(
      'SELECT branch_code, branch_name FROM branches WHERE id = $1',
      [bill.branch_id]
    );
    const branchCode = bill.branch_code || branchResult.rows[0]?.branch_code || '';
    const branchName = branchResult.rows[0]?.branch_name || branchCode;
    const biltyNo = bill.lr_nos || '';
    const entryResult = await client.query(
      `INSERT INTO bill_clear_entries
       (bill_id, bill_no, bilty_no, party_name, bill_date, branch_id, branch_code, branch_name,
        total_bill_amount, amount_received, pending_balance, payment_date, payment_mode, remark, received_by, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
       RETURNING *`,
      [id, bill.bill_no, biltyNo, bill.party_name, bill.bill_date, bill.branch_id, branchCode, branchName,
       total, amount, nextPending, paymentDate, paymentMode, remark, req.user?.username || 'Branch']
    );
    await client.query('COMMIT');
    await logAudit('CLEAR', 'bill_book', id, req.user?.username || 'user', `Bill Clear entry recorded for bill ${bill.bill_no || id}: ₹${amount}`);
    return res.status(201).json({ success: true, bill: { ...bill, advance_received: nextAdvance, balance_due: nextPending, net_balance: nextPending, payment_status: paid ? 'Paid' : 'Partial' }, entry: entryResult.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/bills/:id/clear error:', error.message);
    return res.status(500).json({ error: 'Unable to clear this bill.' });
  } finally {
    client.release();
  }
});

app.get('/api/bill-clear-entries', authMiddleware, async (req, res) => {
  try {
    const role = String(req.user?.role || '').toLowerCase();
    const isBranchUser = role === 'branch' || role === 'branch_user';
    const params = [];
    const conditions = ['COALESCE(e.is_deleted, FALSE) = FALSE'];

    if (isBranchUser) {
      params.push(safeUserBranchId(req));
      conditions.push(`e.branch_id = $${params.length}`);
    } else if (role === 'admin') {
      const selectedBranch = String(req.query.branch || '').trim();
      if (selectedBranch && !ALL_BRANCH_VALUES.has(selectedBranch.toLowerCase())) {
        const branchResult = await pool.query(
          `SELECT id FROM branches
           WHERE LOWER(COALESCE(url_slug, '')) = LOWER($1)
              OR LOWER(COALESCE(branch_code, '')) = LOWER($1)
              OR id::TEXT = $1
           LIMIT 1`,
          [selectedBranch]
        );
        if (!branchResult.rows[0]) return res.status(404).json({ error: 'The selected branch was not found.' });
        params.push(branchResult.rows[0].id);
        conditions.push(`e.branch_id = $${params.length}`);
      }
    }

    const search = String(req.query.search || '').trim();
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(e.bill_no ILIKE $${params.length} OR e.party_name ILIKE $${params.length})`);
    }
    const mode = String(req.query.mode || '').trim();
    if (['Cash', 'Bank', 'UPI', 'Cheque'].includes(mode)) {
      params.push(mode);
      conditions.push(`e.payment_mode = $${params.length}`);
    }

    const dateFilter = String(req.query.date_filter || req.query.dateFilter || '').trim();
    const today = new Date().toISOString().slice(0, 10);
    if (dateFilter === 'today') {
      params.push(today);
      conditions.push(`e.payment_date = $${params.length}::date`);
    } else if (dateFilter === 'week') {
      conditions.push(`e.payment_date >= CURRENT_DATE - INTERVAL '6 days' AND e.payment_date <= CURRENT_DATE`);
    } else if (dateFilter === 'month') {
      conditions.push(`e.payment_date >= DATE_TRUNC('month', CURRENT_DATE)::date AND e.payment_date <= CURRENT_DATE`);
    } else if (dateFilter === 'custom') {
      const start = String(req.query.start_date || '').trim();
      const end = String(req.query.end_date || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end)) {
        params.push(start, end);
        conditions.push(`e.payment_date BETWEEN $${params.length - 1}::date AND $${params.length}::date`);
      }
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    const rowsResult = await pool.query(
      `SELECT e.* FROM bill_clear_entries e ${where} ORDER BY e.payment_date DESC, e.id DESC`,
      params
    );
    const todayResult = await pool.query(
      `SELECT COALESCE(SUM(amount_received),0) AS total FROM bill_clear_entries e ${where} AND e.payment_date = $${params.length + 1}::date`,
      [...params, today]
    );
    const monthResult = await pool.query(
      `SELECT COALESCE(SUM(amount_received),0) AS total FROM bill_clear_entries e ${where} AND e.payment_date >= DATE_TRUNC('month', CURRENT_DATE)::date`,
      params
    );
    const totalResult = await pool.query(
      `SELECT COALESCE(SUM(amount_received),0) AS total FROM bill_clear_entries e ${where}`,
      params
    );

    res.json({
      data: rowsResult.rows,
      today_total: Number(todayResult.rows[0]?.total || 0),
      month_total: Number(monthResult.rows[0]?.total || 0),
      total: Number(totalResult.rows[0]?.total || 0)
    });
  } catch (error) {
    console.error('GET /api/bill-clear-entries error:', error.message);
    res.status(500).json({ error: 'Unable to load Bill Clear entries.' });
  }
});

app.put('/api/bill-clear-entries/:id', authMiddleware, async (req, res) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'manager', 'branch', 'branch_user'].includes(role)) {
    return res.status(403).json({ error: 'You are not allowed to edit Bill Clear entries.' });
  }
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid entry.' });
  const amount = Number(req.body?.amount_received);
  const paymentDate = String(req.body?.payment_date || '').trim();
  const paymentMode = String(req.body?.payment_mode || '').trim();
  const remark = String(req.body?.remark ?? '').trim();
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'Amount Received must be greater than zero.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) return res.status(400).json({ error: 'Valid Payment Date is required.' });
  if (!['Cash', 'Bank', 'UPI', 'Cheque'].includes(paymentMode)) return res.status(400).json({ error: 'Invalid Payment Mode.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entryResult = await client.query(
      'SELECT * FROM bill_clear_entries WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE FOR UPDATE',
      [id]
    );
    if (entryResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill Clear entry not found.' });
    }
    const entry = entryResult.rows[0];
    if (role === 'branch' || role === 'branch_user') {
      if (Number(entry.branch_id) !== safeUserBranchId(req)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'You can edit only your branch entries.' });
      }
    }
    const billResult = await client.query('SELECT * FROM bill_book WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE FOR UPDATE', [entry.bill_id]);
    if (billResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found.' });
    }
    const bill = billResult.rows[0];
    const oldAmount = Number(entry.amount_received || 0);
    const currentPending = Number(bill.net_balance ?? bill.balance_due ?? bill.grand_total ?? 0);
    const nextPending = Math.max(0, currentPending + oldAmount - amount);
    const nextAdvance = Math.max(0, Number(bill.advance_received || 0) - oldAmount + amount);
    const paid = nextPending <= 0.005;
    await client.query(
      `UPDATE bill_clear_entries
       SET amount_received = $1, pending_balance = $2, payment_date = $3,
           payment_mode = $4, remark = $5, updated_at = NOW()
       WHERE id = $6
       RETURNING *`,
      [amount, nextPending, paymentDate, paymentMode, remark, id]
    );
    await client.query(
      `UPDATE bill_book
       SET advance_received = $1, balance_due = $2, net_balance = $2,
           payment_status = $3, status = $3, updated_at = NOW()
       WHERE id = $4`,
      [nextAdvance, nextPending, paid ? 'Paid' : 'Partial', entry.bill_id]
    );
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /api/bill-clear-entries/:id error:', error.message);
    res.status(500).json({ error: 'Unable to edit Bill Clear entry.' });
  } finally {
    client.release();
  }
});

app.delete('/api/bill-clear-entries/:id', authMiddleware, async (req, res) => {
  if (String(req.user?.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({ error: 'Only admin can delete Bill Clear entries.' });
  }
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid entry.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entryResult = await client.query(
      'SELECT * FROM bill_clear_entries WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE FOR UPDATE',
      [id]
    );
    if (entryResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill Clear entry not found.' });
    }
    const entry = entryResult.rows[0];
    await client.query(
      'UPDATE bill_clear_entries SET is_deleted = TRUE, deleted_at = NOW(), updated_at = NOW() WHERE id = $1',
      [id]
    );
    await client.query(
      `UPDATE bill_book
       SET advance_received = GREATEST(0, COALESCE(advance_received,0) - $1),
           balance_due = $2,
           net_balance = $2,
           payment_status = 'Partial',
           status = 'Partial',
           updated_at = NOW()
       WHERE id = $3`,
      [Number(entry.amount_received || 0), Number(entry.pending_balance || 0) + Number(entry.amount_received || 0), entry.bill_id]
    );
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('DELETE /api/bill-clear-entries/:id error:', error.message);
    res.status(500).json({ error: 'Unable to delete Bill Clear entry.' });
  } finally {
    client.release();
  }
});

app.put('/api/bills/:id', authMiddleware, validateBill, checkBillValidation, async (req, res) => {
  const client = await pool.connect();
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    await client.query('BEGIN');
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const branchParams = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const existing = await client.query(`SELECT * FROM bill_book WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition} FOR UPDATE`, branchParams);
    if (existing.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found' });
    }
    const caLock = await client.query('SELECT 1 FROM ca_sheet_export_bills WHERE bill_id = $1', [existing.rows[0].id]);
    if (caLock.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This bill is already locked in a CA sheet and cannot be changed.' });
    }
    const bill = Object.fromEntries(Object.entries(req.body).filter(([key]) => billFields.includes(key) && key !== 'created_by'));
    delete bill.branch_id;
    const fields = Object.keys(bill);
    const values = Object.values(bill);
    const updateParams = [...values, req.params.id];
    const updateBranchCondition = branchId === null ? '' : ` AND branch_id = $${updateParams.push(branchId)}`;
    const result = await client.query(`UPDATE bill_book SET ${fields.map((field, i) => `${field} = $${i + 1}`).join(', ')}, updated_at = NOW() WHERE id = $${fields.length + 1}${updateBranchCondition} RETURNING *`, updateParams);
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    await client.query(
      'UPDATE bill_items SET is_deleted = TRUE, deleted_at = NOW() WHERE bill_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE',
      [req.params.id]
    );
    await insertBillItems(client, req.params.id, items);
    await recordBillDocumentSeriesUsage(client, result.rows[0].branch_id, result.rows[0].bill_no);
    await client.query('COMMIT');
    res.json({ ...result.rows[0], items });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.delete('/api/bills/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  const client = await pool.connect();
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branchCondition = branchId === null ? '' : ' AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, branchId];
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT id FROM bill_book WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branchCondition} FOR UPDATE`,
      params
    );
    if (!existing.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found' });
    }
    const caLock = await client.query('SELECT 1 FROM ca_sheet_export_bills WHERE bill_id = $1', [existing.rows[0].id]);
    if (caLock.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This bill is already locked in a CA sheet and cannot be deleted.' });
    }
    await client.query(
      'UPDATE bill_book SET is_deleted = TRUE, deleted_at = NOW() WHERE id = $1',
      [existing.rows[0].id]
    );
    await client.query('COMMIT');
    res.json({ success: true, id: existing.rows[0].id });
  } catch (err) {
    await client.query('ROLLBACK').catch(rollbackError => console.error('Bill deletion rollback failed:', rollbackError.message));
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

// ==========================================
// MR (MONEY RECEIPTS)
// ==========================================
app.get('/api/mr', authMiddleware, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const branchId = isAdmin ? await resolveAdminBranchId(req, res) : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : `AND branch_id = ${Number(branchId)}`;
    const result = await pool.query(`SELECT * FROM money_receipts WHERE COALESCE(is_deleted, FALSE) = FALSE ${branchCondition} ORDER BY id DESC LIMIT 500`);
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/mr error:', err.message); res.status(503).json({ error: 'Money receipts are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.get('/api/mr/next-number', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(MAX(SUBSTRING(mr_no FROM '[0-9]+$')::BIGINT), 0) AS last_serial FROM money_receipts WHERE mr_no LIKE 'BTC/MEMO/%'`
    );
    res.json({ mr_no: `BTC/MEMO/${String(Number(result.rows[0].last_serial) + 1).padStart(5, '0')}` });
  } catch (error) {
    console.error('Memo number query failed; returning the first serial:', error.message);
    res.json({ mr_no: 'BTC/MEMO/00001', fallback: true });
  }
});

app.get('/api/mr/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const result = await pool.query(
      `SELECT * FROM money_receipts WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition}`,
      params
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'MR not found' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/mr', authMiddleware, async (req, res) => {
  if (!pool) return res.json({ success: true, local: true, message: 'Save this record as a local draft.' });
  const branchId = req.user.role === 'admin'
    ? await resolveAdminBranchId(req, res, req.body)
    : safeUserBranchId(req);
  if (branchId === undefined) return;
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    const { mr_no, mr_date, party_type, party_name, bilty_id, bilty_lr_no, bill_id, bill_no, amount, payment_mode, is_advance, remarks } = req.body;
    const paymentAmount = Number(amount);
    if (!party_type || !party_name || !Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ error: 'Party type, party name, and a positive payment amount are required.' });
    }
    if (bilty_id && bill_id) return res.status(400).json({ error: 'Link a receipt to either a Bilty or a Bill, not both.' });

    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(260627002)');

    let outstanding;
    let linkedDocument;
    if (bilty_id) {
      const branchFilter = branchId === null ? '' : 'AND branch_id = $2';
      const branchParams = branchId === null ? [bilty_id] : [bilty_id, branchId];
      const result = await client.query(`SELECT id, lr_no, COALESCE(NULLIF(grand_total, ''), '0')::NUMERIC AS grand_total, payment_status FROM consignments WHERE id = $1 ${branchFilter} FOR UPDATE`, branchParams);
      if (result.rows.length === 0) {
        await client.query('ROLLBACK'); transactionStarted = false;
        return res.status(404).json({ error: 'Linked Bilty not found.' });
      }
      linkedDocument = result.rows[0];
      const payments = await client.query('SELECT COALESCE(SUM(amount), 0) AS total FROM money_receipts WHERE bilty_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE', [bilty_id]);
      const totalReceived = Number(payments.rows[0].total);
      outstanding = linkedDocument.payment_status === 'Paid' ? 0 : Math.max(Number(linkedDocument.grand_total) - totalReceived, 0);
    } else if (bill_id) {
      const branchFilter = branchId === null ? '' : 'AND branch_id = $2';
      const branchParams = branchId === null ? [bill_id] : [bill_id, branchId];
      const result = await client.query(`SELECT id, bill_no, grand_total, advance_received, balance_due, payment_status FROM bill_book WHERE id = $1 ${branchFilter} FOR UPDATE`, branchParams);
      if (result.rows.length === 0) {
        await client.query('ROLLBACK'); transactionStarted = false;
        return res.status(404).json({ error: 'Linked Bill not found.' });
      }
      linkedDocument = result.rows[0];
      const total = Number(linkedDocument.grand_total) || 0;
      const received = Number(linkedDocument.advance_received) || 0;
      outstanding = linkedDocument.payment_status === 'Paid' ? 0 : Math.max(Number(linkedDocument.balance_due ?? (total - received)), 0);
    }

    if (outstanding !== undefined && paymentAmount > outstanding + 0.005) {
      await client.query('ROLLBACK'); transactionStarted = false;
      return res.status(400).json({ error: `Payment exceeds the outstanding balance of ${outstanding.toFixed(2)}.` });
    }

    let finalMRNo = mr_no;
    if (!finalMRNo || finalMRNo === 'Auto-generated') {
      const lastMR = await client.query(`SELECT COALESCE(MAX(SUBSTRING(mr_no FROM '/([0-9]+)$')::BIGINT), 0) AS last_serial FROM money_receipts WHERE mr_no LIKE 'BTC/MEMO/%'`);
      finalMRNo = `BTC/MEMO/${String(Number(lastMR.rows[0].last_serial) + 1).padStart(5, '0')}`;
    }
    const branchId = req.body.branch_id || req.user.branch_id;
    const result = await client.query(
      `INSERT INTO money_receipts (mr_no, mr_date, branch_id, party_type, party_name, bilty_id, bilty_lr_no, bill_id, bill_no, amount, payment_mode, is_advance, remarks, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [finalMRNo, mr_date || new Date().toISOString().split('T')[0], branchId, party_type, party_name, bilty_id || null, bilty_lr_no || null, bill_id || null, bill_no || null, paymentAmount, payment_mode || 'Cash', is_advance || false, remarks || '', req.user.username]
    );
    await useStock(client, 'mr_book', finalMRNo, req.user.username, branchId);

    if (bilty_id) {
      const payments = await client.query('SELECT COALESCE(SUM(amount), 0) AS total FROM money_receipts WHERE bilty_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE', [bilty_id]);
      const paid = Number(payments.rows[0].total) >= Number(linkedDocument.grand_total);
      await client.query(`UPDATE consignments SET payment_status = $1, mr_no = $2, updated_at = NOW() WHERE id = $3`, [paid ? 'Paid' : 'Unpaid', finalMRNo, bilty_id]);
    }
    if (bill_id) {
      const newBalance = Math.max(outstanding - paymentAmount, 0);
      const newAdvance = Math.max(Number(linkedDocument.grand_total) - outstanding, Number(linkedDocument.advance_received) || 0) + paymentAmount;
      await client.query(`UPDATE bill_book SET advance_received = $1, balance_due = $2, net_balance = $2, payment_status = $3, mr_no = $4, updated_at = NOW() WHERE id = $5`, [newAdvance, newBalance, newBalance <= 0.005 ? 'Paid' : 'Unpaid', finalMRNo, bill_id]);
    }

    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ success: true, mr_no: finalMRNo, data: result.rows[0] });
  } catch (err) {
    if (transactionStarted) await client.query('ROLLBACK');
    res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'MR number already exists.' : err.message });
  } finally { client.release(); }
});

app.delete('/api/mr/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  const client = await pool.connect();
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    await client.query('BEGIN');
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const receiptParams = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const receiptResult = await client.query(`SELECT * FROM money_receipts WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition} FOR UPDATE`, receiptParams);
    if (receiptResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'MR not found.' });
    }
    const receipt = receiptResult.rows[0];
    await client.query('UPDATE money_receipts SET is_deleted = TRUE, deleted_at = NOW() WHERE id = $1 AND branch_id IS NOT DISTINCT FROM $2', [req.params.id, receipt.branch_id]);

    if (receipt.bill_id) {
      const billResult = await client.query('SELECT id, grand_total, advance_received FROM bill_book WHERE id = $1 AND branch_id IS NOT DISTINCT FROM $2 FOR UPDATE', [receipt.bill_id, receipt.branch_id]);
      if (billResult.rows.length > 0) {
        const bill = billResult.rows[0];
        const advance = Math.max((Number(bill.advance_received) || 0) - Number(receipt.amount), 0);
        const balance = Math.max((Number(bill.grand_total) || 0) - advance, 0);
        const lastReceipt = await client.query('SELECT mr_no FROM money_receipts WHERE bill_id = $1 AND branch_id IS NOT DISTINCT FROM $2 AND COALESCE(is_deleted, FALSE) = FALSE ORDER BY id DESC LIMIT 1', [receipt.bill_id, receipt.branch_id]);
        await client.query(`UPDATE bill_book SET advance_received = $1, balance_due = $2, net_balance = $2, payment_status = $3, mr_no = $4, updated_at = NOW() WHERE id = $5 AND branch_id IS NOT DISTINCT FROM $6`, [advance, balance, balance <= 0.005 ? 'Paid' : 'Unpaid', lastReceipt.rows[0]?.mr_no || null, receipt.bill_id, receipt.branch_id]);
      }
    }
    if (receipt.bilty_id) {
      const biltyResult = await client.query(`SELECT id, COALESCE(NULLIF(grand_total, ''), '0')::NUMERIC AS grand_total, basis_booking FROM consignments WHERE id = $1 AND branch_id IS NOT DISTINCT FROM $2 FOR UPDATE`, [receipt.bilty_id, receipt.branch_id]);
      if (biltyResult.rows.length > 0) {
        const bilty = biltyResult.rows[0];
        const payments = await client.query('SELECT COALESCE(SUM(amount), 0) AS total FROM money_receipts WHERE bilty_id = $1 AND branch_id IS NOT DISTINCT FROM $2 AND COALESCE(is_deleted, FALSE) = FALSE', [receipt.bilty_id, receipt.branch_id]);
        const lastReceipt = await client.query('SELECT mr_no FROM money_receipts WHERE bilty_id = $1 AND branch_id IS NOT DISTINCT FROM $2 AND COALESCE(is_deleted, FALSE) = FALSE ORDER BY id DESC LIMIT 1', [receipt.bilty_id, receipt.branch_id]);
        const paidByReceipt = Number(payments.rows[0].total) >= Number(bilty.grand_total);
        const paidAtBooking = String(bilty.basis_booking || '').trim().toLowerCase() === 'paid';
        await client.query(`UPDATE consignments SET payment_status = $1, mr_no = $2, updated_at = NOW() WHERE id = $3 AND branch_id IS NOT DISTINCT FROM $4`, [paidByReceipt || paidAtBooking ? 'Paid' : 'Unpaid', lastReceipt.rows[0]?.mr_no || null, receipt.bilty_id, receipt.branch_id]);
      }
    }
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

// ==========================================
// AUDIT, CUSTOMERS, GATE PASS, GADI CHALLAN
// ==========================================
app.get('/api/audit', authMiddleware, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const branchCondition = isAdmin ? '' : `WHERE branch_id = ${safeUserBranchId(req)}`;
    const result = await pool.query(`SELECT * FROM audit_logs ${branchCondition} ORDER BY id DESC LIMIT 200`);
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/audit error:', err.message); res.status(503).json({ error: 'Audit records are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.get('/api/customers', authMiddleware, async (req, res) => {
  let client;
  let transactionStarted = false;
  try {
    const isAdmin = req.user.role === 'admin';
    const branchId = isAdmin ? await resolveAdminBranchId(req, res) : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : 'AND branch_id = $1';
    const params = branchId === null ? [] : [Number(branchId)];
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(260627003)');
    const updatedCount = await backfillPartyMasterCodes(client, 'customers');
    if (updatedCount) console.info(`Assigned customer codes to ${updatedCount} legacy Party records.`);
    const result = await client.query(
      `SELECT * FROM customers
       WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(is_active, TRUE) = TRUE
         ${branchCondition}
       ORDER BY customer_name`,
      params
    );
    await client.query('COMMIT');
    transactionStarted = false;
    res.json(result.rows.map(customer => ({
      ...customer,
      customer_code: customer.customer_code || (customer.id ? `CUST-${String(customer.id).padStart(3, '0')}` : ''),
      party_code: customer.customer_code || (customer.id ? `CUST-${String(customer.id).padStart(3, '0')}` : ''),
      code: customer.customer_code || (customer.id ? `CUST-${String(customer.id).padStart(3, '0')}` : '')
    })));
  }
  catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Customer list rollback failed:', rollbackError.message); }
    }
    console.error('GET /api/customers error:', err.message);
    res.status(503).json({ error: 'Customers are temporarily unavailable.', details: err.message, code: err.code || null });
  } finally {
    if (client) client.release();
  }
});

app.get('/api/customers/:id', authMiddleware, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const branchId = isAdmin ? await resolveAdminBranchId(req, res) : safeUserBranchId(req);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, Number(branchId)];
    const result = await pool.query(
      `SELECT * FROM customers WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${branchCondition}`,
      params
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found.' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/customers', authMiddleware, async (req, res) => {
  const customerName = String(req.body.customer_name || req.body.name || '').trim();
  const mobile = String(req.body.mobile || req.body.phone || '').trim();
  if (!customerName || !mobile) return res.status(400).json({ error: 'Customer name and mobile are required.' });
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(260627003)');
    let customerCode = String(req.body.customer_code || '').trim();
    if (!customerCode) customerCode = await nextPartyMasterCode(client, 'customers');
    const branchId = req.user.role === 'admin' ? req.body.branch_id || null : safeUserBranchId(req);
    const result = await client.query(
      `INSERT INTO customers (customer_code, customer_name, mobile, phone, whatsapp, email, address, city, state, pincode, gst_no, pan_no, customer_type, credit_limit, credit_days, opening_balance, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [customerCode, customerName, mobile, mobile, req.body.whatsapp || mobile, req.body.email || null, req.body.address || null, req.body.city || null, req.body.state || null, req.body.pincode || null, req.body.gst_no || null, req.body.pan_no || null, req.body.customer_type || 'Cash', Number(req.body.credit_limit) || 0, Number(req.body.credit_days) || 0, Number(req.body.opening_balance) || 0, branchId]
    );
    await client.query('COMMIT');
    transactionStarted = false;
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Customer save rollback failed:', rollbackError.message); }
    }
    res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'Customer code already exists.' : err.message });
  } finally { client.release(); }
});

app.put('/api/customers/:id', authMiddleware, async (req, res) => {
  const branchId = req.user.role === 'admin'
    ? await resolveAdminBranchId(req, res)
    : safeUserBranchId(req);
  if (branchId === undefined) return;
  if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
  const fields = {
    customer_code: req.body.customer_code, customer_name: req.body.customer_name || req.body.name, mobile: req.body.mobile || req.body.phone,
    phone: req.body.mobile || req.body.phone, whatsapp: req.body.whatsapp, email: req.body.email, address: req.body.address, city: req.body.city,
    state: req.body.state, pincode: req.body.pincode, gst_no: req.body.gst_no, pan_no: req.body.pan_no, customer_type: req.body.customer_type,
    credit_limit: req.body.credit_limit, credit_days: req.body.credit_days, opening_balance: req.body.opening_balance, is_active: req.body.is_active
  };
  if (!String(req.body.customer_name || req.body.name || '').trim() || !String(req.body.mobile || req.body.phone || '').trim()) {
    return res.status(400).json({ error: 'Customer name and mobile are required.' });
  }

  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(260627003)');
    const customerBranchCondition = branchId === null ? '' : 'AND branch_id = $2';
    const currentCustomer = await client.query(
      `SELECT customer_code FROM customers
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ${customerBranchCondition}
       FOR UPDATE`,
      branchId === null ? [req.params.id] : [req.params.id, branchId]
    );
    if (!currentCustomer.rows[0]) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(404).json({ error: 'Customer not found.' });
    }
    const requestedCode = String(req.body.customer_code || '').trim();
    fields.customer_code = requestedCode || String(currentCustomer.rows[0].customer_code || '').trim()
      || await nextPartyMasterCode(client, 'customers');
    const updates = Object.entries(fields).filter(([, value]) => value !== undefined);
    const values = updates.map(([, value]) => value);
    const assignments = updates.map(([field], index) => `${field} = $${index + 1}`);
    const branchCondition = branchId === null ? '' : ` AND branch_id = $${values.length + 2}`;
    const params = [...values, req.params.id];
    if (branchId !== null) params.push(branchId);
    const result = await client.query(`UPDATE customers SET ${assignments.join(', ')} WHERE id = $${values.length + 1} AND COALESCE(is_deleted, FALSE) = FALSE${branchCondition} RETURNING *`, params);
    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ success: true, data: result.rows[0] });
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Customer update rollback failed:', rollbackError.message); }
    }
    res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'Customer code already exists.' : err.message });
  } finally {
    if (client) client.release();
  }
});

app.delete('/api/customers/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const branchId = req.user.role === 'admin'
      ? await resolveAdminBranchId(req, res)
      : safeUserBranchId(req);
    if (branchId === undefined) return;
    if (branchId === 0) return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    const branchCondition = branchId === null ? '' : ' AND branch_id = $2';
    const params = branchId === null ? [req.params.id] : [req.params.id, branchId];
    const result = await pool.query(
      `UPDATE customers SET is_active = FALSE, is_deleted = TRUE, deleted_at = NOW()
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branchCondition} RETURNING id`,
      params
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found.' });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/gate-pass', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const result = await pool.query(
      `SELECT * FROM gate_passes ${branch.sql ? `WHERE ${branch.sql}` : ''} ORDER BY id DESC LIMIT 100`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/gate-pass error:', err.message); res.status(503).json({ error: 'Gate passes are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.get('/api/gate-pass/next-number', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(MAX(SUBSTRING(pass_no FROM '[0-9]+$')::BIGINT), 0) AS last_serial FROM gate_passes WHERE pass_no LIKE 'BTC/GP/%'`
    );
    res.json({ pass_no: `BTC/GP/${String(Number(result.rows[0].last_serial) + 1).padStart(5, '0')}` });
  } catch (error) {
    console.error('Gate pass number query failed; returning the first serial:', error.message);
    res.json({ pass_no: 'BTC/GP/00001', fallback: true });
  }
});

app.post('/api/gate-pass', authMiddleware, async (req, res) => {
  if (!pool) return res.json({ success: true, local: true, message: 'Save this record as a local draft.' });
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const { lr_no, vehicle_no, driver_name, driver_mobile, material_desc, quantity, weight, valid_until, issued_by } = req.body;
    const result = await pool.query(`SELECT pass_no FROM gate_passes WHERE pass_no LIKE $1 ORDER BY id DESC LIMIT 1`, ['BTC/GP/%']);
    let nextSerial = 1;
    if (result.rows.length > 0 && result.rows[0].pass_no) {
      const parts = result.rows[0].pass_no.split('/'); if (parts.length === 3) nextSerial = parseInt(parts[2]) + 1;
    }
    const pass_no = `BTC/GP/${String(nextSerial).padStart(5, '0')}`;
    const row = await pool.query(`INSERT INTO gate_passes (pass_no, branch_id, lr_no, vehicle_no, driver_name, driver_mobile, material_desc, quantity, weight, valid_until, issued_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [pass_no, branchId, lr_no, vehicle_no, driver_name, driver_mobile, material_desc, quantity, weight, valid_until, issued_by]);
    res.json(row.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/gadi-challan', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const conditions = ['COALESCE(is_deleted, FALSE) = FALSE'];
    if (branch.sql) conditions.push(branch.sql);
    const result = await pool.query(
      `SELECT * FROM gadi_challans WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT 100`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/gadi-challan error:', err.message); res.status(503).json({ error: 'Gadi challans are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.get('/api/gadi-challan/next-number', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(MAX(SUBSTRING(challan_no FROM '[0-9]+$')::BIGINT), 0) AS last_serial FROM gadi_challans WHERE challan_no LIKE 'BTC/CH/%'`
    );
    res.json({ challan_no: `BTC/CH/${String(Number(result.rows[0].last_serial) + 1).padStart(5, '0')}` });
  } catch (error) {
    console.error('Challan number query failed; returning the first serial:', error.message);
    res.json({ challan_no: 'BTC/CH/00001', fallback: true });
  }
});

app.get('/api/gadi-challan/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 2);
    const result = await pool.query(
      `SELECT * FROM gadi_challans WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branch.sql ? ` AND ${branch.sql}` : ''}`,
      [req.params.id, ...branch.params]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Challan not found' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/gadi-challan', authMiddleware, async (req, res) => {
  if (!pool) return res.json({ success: true, local: true, message: 'Save this record as a local draft.' });
  const client = await pool.connect();
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const c = { ...req.body, branch_id: branchId };
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [260627003]);
    const result = await client.query(`SELECT challan_no FROM gadi_challans WHERE challan_no LIKE $1 ORDER BY id DESC LIMIT 1`, ['BTC/CH/%']);
    let nextSerial = 1;
    if (result.rows.length > 0 && result.rows[0].challan_no) {
      const parts = result.rows[0].challan_no.split('/'); if (parts.length === 3) nextSerial = parseInt(parts[2]) + 1;
    }
    c.challan_no = `BTC/CH/${String(nextSerial).padStart(5, '0')}`;
    const numericFields = ['freight_amount', 'advance_paid', 'balance_due', 'toll_expense', 'diesel_expense', 'other_expense', 'tds_deduction', 'net_payable', 'broker_commission'];
    numericFields.forEach(field => { if (c[field] === '' || c[field] === null || c[field] === undefined) c[field] = null; else c[field] = parseFloat(c[field]); });
    const keys = Object.keys(c); const values = Object.values(c);
    const row = await client.query(`INSERT INTO gadi_challans (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    await useStock(client, 'challan_book', row.rows[0].challan_no, req.user.username, c.branch_id);
    await client.query('COMMIT');
    res.json(row.rows[0]);
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Challan transaction rollback failed:', rollbackError.message); }
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.delete('/api/gadi-challan/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 2);
    const result = await pool.query(
      `UPDATE gadi_challans SET is_deleted = TRUE, deleted_at = NOW() WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING id`,
      [req.params.id, ...branch.params]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Vehicle challan not found.' });
    return res.json({ success: true, id: result.rows[0].id });
  } catch (error) {
    console.error('DELETE /api/gadi-challan error:', error.message);
    return res.status(500).json({ error: 'Unable to archive the vehicle challan.' });
  }
});

const documentStockTypes = ['bilty', 'mr', 'gadi_challan', 'billing', 'gate_pass', 'pod', 'lr_copy'];

app.get('/api/stock', authMiddleware, async (req, res) => {
  try {
    const branchFilter = req.user?.role === 'branch' || req.user?.role === 'branch_user'
      ? 'AND branch_id = $1'
      : '';
    const result = await pool.query(`
      SELECT
        CASE item_type WHEN 'bilty_book' THEN 'bilty' WHEN 'bill_book' THEN 'billing'
          WHEN 'mr_book' THEN 'mr' WHEN 'challan_book' THEN 'gadi_challan'
          WHEN 'lr_copy_book' THEN 'lr_copy' END AS document_type,
        name, item_type AS type,
        COALESCE(batch_stock.total_stock, total_quantity) AS total_stock,
        GREATEST(
          COALESCE(batch_stock.total_stock, total_quantity) -
          COALESCE(batch_stock.available, GREATEST(total_quantity - used_quantity, 0)) -
          COALESCE(branch_stock.remaining, 0), 0
        ) AS used_count,
        COALESCE(batch_stock.available, GREATEST(total_quantity - used_quantity, 0)) AS remaining_count,
        low_stock_limit, branch_id
      FROM stock_items
      LEFT JOIN LATERAL (
        SELECT SUM(quantity)::INTEGER AS total_stock, SUM(available_quantity)::INTEGER AS available
        FROM stationery_stock_batches AS batches
        WHERE batches.book_type = stock_items.item_type
      ) AS batch_stock ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(remaining)::INTEGER AS remaining
        FROM stationery_stocks AS assigned
        WHERE assigned.book_type = stock_items.item_type
      ) AS branch_stock ON TRUE
      WHERE is_active = TRUE
        AND item_type IN ('bilty_book', 'bill_book', 'mr_book', 'challan_book', 'lr_copy_book')
        ${branchFilter}
      ORDER BY CASE item_type WHEN 'bilty_book' THEN 1 WHEN 'bill_book' THEN 2
        WHEN 'mr_book' THEN 3 WHEN 'challan_book' THEN 4 ELSE 5 END
    `, branchFilter ? [req.user.branch_id] : []);
    res.json({ data: result.rows });
  } catch (err) {
    console.error('Stock lookup error:', err.message);
    res.status(503).json({ error: 'Stock data is temporarily unavailable.', details: err.message, code: err.code || null });
  }
});

app.get('/api/stock/history', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branchCondition = branchId === null ? '' : 'WHERE history.branch_id = $1';
    const result = await pool.query(`
      SELECT history.id, history.action, history.document_number, history.used_by,
        history.date, history.branch_id, COALESCE(branches.branch_name, branches.branch_code, 'Head Office') AS branch,
        item.name, item.item_type AS type
      FROM stock_history AS history
      JOIN stock_items AS item ON item.id = history.stock_item_id
      LEFT JOIN branches ON branches.id = history.branch_id
      ${branchCondition}
      ORDER BY history.date DESC, history.id DESC
      LIMIT 1000
    `, branchId === null ? [] : [branchId]);
    res.json({ data: result.rows });
  } catch (error) {
    console.error('Stock history lookup error:', error.message);
    res.status(503).json({ error: 'Stock history is temporarily unavailable.', details: error.message });
  }
});

app.post('/api/stock/use', authMiddleware, async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Stock usage cannot be recorded while the database is unavailable.' });
  let client;
  try {
    client = await pool.connect();
    const { type, document_type: documentType, document_number: documentNumber } = req.body || {};
    const stockType = type || documentType;
    if (!BOOK_TYPES[stockType] || typeof documentNumber !== 'string' || !documentNumber.trim()) {
      return res.status(400).json({ error: 'A valid book type and document number are required.' });
    }
    await client.query('BEGIN');
    await useStock(client, stockType, documentNumber.trim(), req.user.username, req.user.branch_id);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Stock usage rollback failed:', rollbackError.message); }
    }
    console.error('Stock use failed:', error.message);
    res.status(500).json({ error: error.message });
  } finally {
    client?.release();
  }
});

app.post('/api/stock/add', authMiddleware, async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Stock purchases cannot be recorded while the database is unavailable.' });
  let client;
  try {
    client = await pool.connect();
    if (String(req.user.role || '').toLowerCase() !== 'admin') return res.status(403).json({ error: 'Only admin can add stock' });
    const { document_type: documentType } = req.body;
    const quantity = Number(req.body.quantity);
    if (!documentStockTypes.includes(documentType)) return res.status(404).json({ error: 'Unknown document type' });
    if (!Number.isSafeInteger(quantity) || quantity <= 0) return res.status(400).json({ error: 'Purchase quantity must be a positive whole number' });
    const bookType = Object.values(BOOK_TYPES).find((book) => book.documentType === documentType);
    if (!bookType) return res.status(404).json({ error: 'Unknown document book type' });
    const stockType = Object.keys(BOOK_TYPES).find((type) => BOOK_TYPES[type] === bookType);
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE stock_items SET total_quantity = COALESCE(total_quantity, 0) + $1,
        remaining_quantity = GREATEST(COALESCE(total_quantity, 0) + $1 - COALESCE(used_quantity, 0), 0)
       WHERE item_type = $2 AND is_active = TRUE
       RETURNING item_type AS type, total_quantity AS total_stock, used_quantity AS used_count,
         remaining_quantity AS remaining_count`,
      [quantity, stockType]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Stock record not found' });
    }
    const batchSerial = `STOCK-API-${Date.now()}`
    await client.query(
      `INSERT INTO stationery_stock_batches
         (book_type, quantity, available_quantity, start_no, end_no, source, created_by)
       VALUES ($1, $2, $2, $3, $4, 'direct', $5)`,
      [stockType, quantity, `${batchSerial}-0001`, `${batchSerial}-${String(quantity).padStart(4, '0')}`, req.user.username]
    );
    const stockItem = await client.query('SELECT id FROM stock_items WHERE item_type = $1 AND is_active = TRUE', [stockType]);
    await client.query(
      `INSERT INTO stock_history (stock_item_id, action, used_by, date, branch_id)
       VALUES ($1, 'added', $2, CURRENT_DATE, $3)`,
      [stockItem.rows[0].id, req.user.username, req.user.branch_id || null]
    );
    await client.query('COMMIT');
    res.json({ data: result.rows[0] });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Stock add rollback failed:', rollbackError.message); }
    }
    console.error('Stock add error:', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    client?.release();
  }
});

// ==========================================
// TRANSIT / MANIFEST MODULE
// ==========================================
app.get('/api/manifests', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const conditions = ['COALESCE(m.is_deleted, FALSE) = FALSE'];
    if (branch.sql) conditions.push(`m.${branch.sql}`);
    const result = await pool.query(
      `SELECT m.*, COUNT(mi.id) as total_lrs, STRING_AGG(mi.lr_no, ', ') as lr_nos
       FROM manifests m
       LEFT JOIN manifest_items mi ON m.id = mi.manifest_id AND COALESCE(mi.is_deleted, FALSE) = FALSE
       WHERE ${conditions.join(' AND ')}
       GROUP BY m.id ORDER BY m.created_at DESC LIMIT 200`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/manifests error:', err.message); res.status(503).json({ error: 'Manifests are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.delete('/api/manifests/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  const client = await pool.connect();
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 2);
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE manifests SET is_deleted = TRUE, deleted_at = NOW()
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branch.sql ? ` AND ${branch.sql}` : ''}
       RETURNING id`,
      [req.params.id, ...branch.params]
    );
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Branch transfer not found.' });
    }
    await client.query(
      'UPDATE manifest_items SET is_deleted = TRUE, deleted_at = NOW() WHERE manifest_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE',
      [req.params.id]
    );
    await client.query('COMMIT');
    return res.json({ success: true, id: result.rows[0].id });
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError) => console.error('Manifest delete rollback failed:', rollbackError.message));
    console.error('DELETE /api/manifests error:', error.message);
    return res.status(500).json({ error: 'Unable to archive the branch transfer.' });
  } finally {
    client.release();
  }
});

app.post('/api/manifests', authMiddleware, async (req, res) => {
  try {
    const { manifest_no, manifest_date, branch_id, from_branch, to_branch, vehicle_no, driver_name, driver_mobile, lr_nos, status, remarks } = req.body;
    const bId = await resolveRequestBranchId(req, res, req.body);
    if (bId === undefined) return;
    if (bId === null && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    }
    const year = String(new Date().getFullYear()).slice(-2);
    let finalManifestNo = manifest_no;
    if (!finalManifestNo) {
      const lastManifest = await pool.query(`SELECT manifest_no FROM manifests WHERE manifest_no LIKE $1 ORDER BY id DESC LIMIT 1`, [`MF/${year}/%`]);
      let nextSerial = 1;
      if (lastManifest.rows.length > 0 && lastManifest.rows[0].manifest_no) {
        const parts = lastManifest.rows[0].manifest_no.split('/'); nextSerial = parseInt(parts[2] || '0') + 1;
      }
      finalManifestNo = `MF/${year}/${String(nextSerial).padStart(4, '0')}`;
    }
    const lrArray = lr_nos ? lr_nos.split(',').map(lr => lr.trim()).filter(Boolean) : [];
    if (bId !== null) {
      for (const lr_no of lrArray) {
        const consignment = await pool.query(
          'SELECT id FROM consignments WHERE lr_no = $1 AND branch_id = $2 AND COALESCE(is_deleted, FALSE) = FALSE',
          [lr_no, bId]
        );
        if (!consignment.rows[0]) {
          return res.status(403).json({ error: 'Referenced bilty does not belong to the selected branch.' });
        }
      }
    }
    const result = await pool.query(`INSERT INTO manifests (manifest_no, manifest_date, branch_id, from_branch, to_branch, vehicle_no, driver_name, driver_mobile, status, remarks, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`, [finalManifestNo, manifest_date || new Date().toISOString().split('T')[0], bId, from_branch, to_branch, vehicle_no, driver_name, driver_mobile, status || 'Created', remarks || '', req.user.username]);
    const manifestId = result.rows[0].id;
    if (lrArray.length > 0) {
      for (const lr_no of lrArray) {
        await pool.query(`INSERT INTO manifest_items (manifest_id, lr_no, branch_id) VALUES ($1, $2, $3)`, [manifestId, lr_no, bId]);
        const consignmentBranch = bId === null ? '' : ' AND branch_id = $4';
        const params = bId === null ? [vehicle_no, driver_name, lr_no] : [vehicle_no, driver_name, lr_no, bId];
        await pool.query(`UPDATE consignments SET status = 'In-Transit', lorry_no = $1, driver_name = $2 WHERE lr_no = $3${consignmentBranch}`, params);
      }
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// PUBLIC POD UPLOAD & VIEW
// ==========================================
app.post('/api/public/pod-upload', async (req, res) => {
  try {
    const { lr_no, delivery_date, delivered_by, receiver_name, receiver_phone, delivery_remarks, photo_url } = req.body;
    if (!lr_no) return res.status(400).json({ error: 'LR Number is required' });
    const biltyCheck = await pool.query('SELECT id, lr_no FROM consignments WHERE lr_no = $1 AND COALESCE(is_deleted, FALSE) = FALSE', [lr_no]);
    if (biltyCheck.rows.length === 0) return res.status(404).json({ error: 'Bilty not found' });
    const finalDate = delivery_date || new Date().toISOString().split('T')[0];
    const result = await pool.query(`INSERT INTO pod_records (lr_no, branch_id, delivery_date, delivered_by, receiver_name, receiver_phone, delivery_remarks, photo_url, status) VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, 'Delivered') RETURNING *`, [lr_no, finalDate, delivered_by || '', receiver_name || '', receiver_phone || '', delivery_remarks || '', photo_url || '']);
    await pool.query("UPDATE consignments SET pod_status = 'Delivered', pod_date = $1 WHERE lr_no = $2 AND COALESCE(is_deleted, FALSE) = FALSE", [finalDate, lr_no]);
    res.json({ success: true, message: 'POD uploaded successfully!', data: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/pod-view', async (req, res) => {
  try {
    const lr_no = req.query.lr_no;
    if (!lr_no) return res.status(400).json({ error: 'LR Number is required' });
    const podResult = await pool.query(`SELECT * FROM pod_records WHERE lr_no = $1 ORDER BY created_at DESC LIMIT 1`, [lr_no]);
    const biltyResult = await pool.query(`SELECT lr_no, lr_date, consignor_name, consignee_name, from_name, to_name, packages, actual_weight, grand_total, status, pod_status FROM consignments WHERE lr_no = $1 AND COALESCE(is_deleted, FALSE) = FALSE`, [lr_no]);
    if (podResult.rows.length === 0 && biltyResult.rows.length === 0) return res.status(404).json({ error: 'No POD or Bilty found' });
    res.json({ success: true, pod: podResult.rows[0] || null, bilty: biltyResult.rows[0] || null });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// TRIP MANAGEMENT MODULE
// ==========================================
app.get('/api/trips', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const result = await pool.query(
      `SELECT * FROM trips ${branch.sql ? `WHERE ${branch.sql}` : ''} ORDER BY trip_date DESC LIMIT 200`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/trips error:', err.message); res.status(503).json({ error: 'Trips are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/trips', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const t = { ...req.body, branch_id: branchId }; if (!t.created_by) t.created_by = req.user.username;
    const year = String(new Date().getFullYear()).slice(-2);
    const result = await pool.query(`SELECT trip_no FROM trips WHERE trip_no LIKE $1 ORDER BY id DESC LIMIT 1`, [`TRP/${year}/%`]);
    let nextSerial = 1;
    if (result.rows.length > 0 && result.rows[0].trip_no) {
      const parts = result.rows[0].trip_no.split('/'); if (parts.length === 3) nextSerial = parseInt(parts[2]) + 1;
    }
    t.trip_no = `TRP/${year}/${String(nextSerial).padStart(4, '0')}`;
    const keys = Object.keys(t); const values = Object.values(t);
    const row = await pool.query(`INSERT INTO trips (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(row.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/trips/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const id = req.params.id; const data = { ...req.body }; delete data.id; delete data.created_at; delete data.branch_id; data.updated_at = new Date().toISOString();
    const keys = Object.keys(data); const values = Object.values(data);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', '); values.push(id);
    const branch = buildBranchCondition({ branchId }, values.length + 1);
    values.push(...branch.params);
    const result = await pool.query(
      `UPDATE trips SET ${setClause} WHERE id = $${keys.length + 1}${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING *`,
      values
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Trip not found.' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// SMART RATE ENGINE MODULE
// ==========================================
app.get('/api/rates', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const conditions = ['COALESCE(is_deleted, FALSE) = FALSE'];
    if (branch.sql) conditions.push(branch.sql);
    const result = await pool.query(
      `SELECT * FROM rate_contracts WHERE ${conditions.join(' AND ')} ORDER BY from_city, to_city, effective_from DESC`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/rates error:', err.message); res.status(503).json({ error: 'Rates are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.post('/api/rates', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    const r = { ...req.body, branch_id: branchId }; if (!r.created_by) r.created_by = req.user.username;
    const keys = Object.keys(r); const values = Object.values(r);
    const row = await pool.query(`INSERT INTO rate_contracts (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, values);
    res.json(row.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/rates/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const id = req.params.id; const data = { ...req.body }; delete data.id; delete data.created_at; delete data.branch_id; data.updated_at = new Date().toISOString();
    const keys = Object.keys(data); const values = Object.values(data);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', '); values.push(id);
    const branch = buildBranchCondition({ branchId }, values.length + 1);
    values.push(...branch.params);
    const result = await pool.query(
      `UPDATE rate_contracts SET ${setClause} WHERE id = $${keys.length + 1}${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING *`,
      values
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Rate contract not found.' });
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/rates/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 2);
    const result = await pool.query(
      `UPDATE rate_contracts SET is_deleted = TRUE, deleted_at = NOW(), is_active = FALSE
       WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING id`,
      [req.params.id, ...branch.params]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Rate contract not found.' });
    return res.json({ success: true, id: result.rows[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/rates/calculate', authMiddleware, async (req, res) => {
  try {
    const { from_city, to_city, weight_kg, packages, party_code } = req.body;
    if (!from_city || !to_city) return res.status(400).json({ error: 'From and To cities are required' });
    const today = new Date().toISOString().split('T')[0];
    let query = `SELECT * FROM rate_contracts WHERE COALESCE(is_deleted, FALSE) = FALSE AND from_city = $1 AND to_city = $2 AND effective_from <= $3 AND (effective_to IS NULL OR effective_to >= $3) AND COALESCE(is_active, TRUE) = TRUE`;
    const params = [from_city, to_city, today];
    if (party_code) { query += ` AND (party_code = $4 OR party_code IS NULL)`; params.push(party_code); }
    const branchId = await resolveRequestBranchId(req, res, req.body);
    if (branchId === undefined) return;
    if (branchId !== null) {
      query += ` AND branch_id = $${params.length + 1}`;
      params.push(branchId);
    }
    query += ` ORDER BY party_code DESC NULLS LAST, weight_from DESC LIMIT 1`;
    const result = await pool.query(query, params);
    if (result.rows.length === 0) return res.json({ found: false, message: 'No rate contract found', freight: 0 });
    const rate = result.rows[0]; let freight = 0;
    if (rate.rate_type === 'per_kg' && weight_kg) freight = parseFloat(weight_kg) * parseFloat(rate.rate_per_kg);
    else if (rate.rate_type === 'per_pkg' && packages) freight = parseFloat(packages) * parseFloat(rate.rate_per_pkg);
    else if (rate.rate_type === 'fixed') freight = parseFloat(rate.fixed_rate || 0);
    if (rate.min_charge && freight < parseFloat(rate.min_charge)) freight = parseFloat(rate.min_charge);
    res.json({ found: true, rate_contract: rate, freight: Math.round(freight * 100) / 100, calculation: { weight_kg, packages, rate_applied: rate.rate_type === 'per_kg' ? rate.rate_per_kg : rate.rate_per_pkg, min_charge: rate.min_charge } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// ADVANCED ACCOUNTING MODULE
// ==========================================
app.get('/api/accounts/summary', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const branchCondition = branch.sql ? `AND ${branch.sql}` : '';
    const branchWhere = branch.sql ? `WHERE ${branch.sql}` : '';
    const receivableRes = await pool.query(`SELECT COALESCE(SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)), 0) as total FROM consignments WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(payment_status, 'Unpaid') = 'Unpaid' ${branchCondition}`, branch.params);
    const payableRes = await pool.query(`SELECT COALESCE(SUM(balance_due), 0) as total FROM gadi_challans WHERE COALESCE(is_deleted, FALSE) = FALSE AND balance_due > 0 ${branchCondition}`, branch.params);
    const revenueRes = await pool.query(`SELECT COALESCE(SUM(CAST(NULLIF(regexp_replace(COALESCE(grand_total,'0'), '[^0-9.-]', '', 'g'), '') AS NUMERIC)), 0) as total FROM consignments WHERE COALESCE(is_deleted, FALSE) = FALSE AND COALESCE(payment_status, 'Unpaid') = 'Paid' ${branchCondition}`, branch.params);
    const expenseRes = await pool.query(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses ${branchWhere}`, branch.params);
    const tdsRes = await pool.query(`SELECT COALESCE(SUM(tds_deduction), 0) as total FROM gadi_challans WHERE COALESCE(is_deleted, FALSE) = FALSE ${branchCondition}`, branch.params);
    res.json({
      success: true, data: {
        total_receivable: parseFloat(receivableRes.rows[0].total || 0), total_payable: parseFloat(payableRes.rows[0].total || 0),
        total_revenue: parseFloat(revenueRes.rows[0].total || 0), total_expenses: parseFloat(expenseRes.rows[0].total || 0),
        tds_pending: parseFloat(tdsRes.rows[0].total || 0), net_profit: parseFloat(revenueRes.rows[0].total || 0) - parseFloat(expenseRes.rows[0].total || 0)
      }
    });
  } catch (err) { console.error('GET /api/accounts/summary error:', err.message); res.json({}); }
});

app.get('/api/accounts/tds-register', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const conditions = ['COALESCE(is_deleted, FALSE) = FALSE', 'tds_deduction > 0'];
    if (branch.sql) conditions.push(branch.sql);
    const result = await pool.query(
      `SELECT challan_no, issue_date, broker_name, freight_amount, tds_deduction, net_payable
       FROM gadi_challans WHERE ${conditions.join(' AND ')} ORDER BY issue_date DESC LIMIT 200`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/accounts/tds-register error:', err.message); res.status(503).json({ error: 'TDS records are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

// ==========================================
// E-WAY BILL MODULE
// ==========================================
app.get('/api/eway-bills', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId });
    const branchCondition = branch.sql ? `AND c.${branch.sql}` : '';
    const result = await pool.query(
      `SELECT c.id, c.lr_no, c.lr_date, c.consignor_name, c.consignee_name, c.from_name, c.to_name, c.declared_value, c.eway_bill_no, c.eway_valid_upto, c.transporter_id, c.transporter_name, c.status, c.from_state, c.to_state
       FROM consignments c
       WHERE COALESCE(c.is_deleted, FALSE) = FALSE
         AND CAST(c.declared_value AS NUMERIC) > CASE WHEN c.from_state IS NOT NULL AND c.to_state IS NOT NULL AND UPPER(TRIM(c.from_state)) = UPPER(TRIM(c.to_state)) THEN 100000 ELSE 50000 END
         ${branchCondition}
       ORDER BY c.lr_date DESC LIMIT 200`,
      branch.params
    );
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/eway-bills error:', err.message); res.status(503).json({ error: 'E-way bills are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.put('/api/eway-bills/:id', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    const branch = buildBranchCondition({ branchId }, 6);
    const id = req.params.id; const { eway_bill_no, eway_valid_upto, transporter_id, transporter_name } = req.body;
    const result = await pool.query(
      `UPDATE consignments SET eway_bill_no = $1, eway_valid_upto = $2, transporter_id = $3, transporter_name = $4, updated_at = NOW()
       WHERE id = $5${branch.sql ? ` AND ${branch.sql}` : ''} RETURNING id, lr_no, eway_bill_no`,
      [eway_bill_no || null, eway_valid_upto || null, transporter_id || null, transporter_name || null, id, ...branch.params]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Consignment not found.' });
    res.json({ success: true, data: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// USER MANAGEMENT MODULE
// ==========================================
app.get('/api/users', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can view all users' });
    const result = await pool.query(`SELECT u.id, u.username, u.email, u.full_name, u.role, u.branch_id, COALESCE(u.is_active, TRUE) as is_active, u.created_at, b.branch_code, b.branch_name, b.city FROM users u LEFT JOIN branches b ON u.branch_id = b.id WHERE COALESCE(u.is_deleted, FALSE) = FALSE ORDER BY u.created_at DESC`);
    res.json({ data: result.rows });
  } catch (err) { console.error('GET /api/users error:', err.message); res.status(503).json({ error: 'Users are temporarily unavailable.', details: err.message, code: err.code || null }); }
});

app.get('/api/branch/users', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'branch' && req.user.role !== 'branch_user') {
      return res.status(403).json({ error: 'Only branch staff can view their branch users.' });
    }
    const branchId = Number(req.user.branch_id);
    if (!Number.isSafeInteger(branchId) || branchId < 1) {
      return res.status(403).json({ error: 'Your account is not assigned to a branch.' });
    }
    const result = await pool.query(
      `SELECT id, username, full_name, role, COALESCE(is_active, TRUE) AS is_active
       FROM users WHERE branch_id = $1 AND role <> 'admin' ORDER BY full_name, username`,
      [branchId]
    );
    res.json({ data: result.rows });
  } catch (err) {
    console.error('GET /api/branch/users error:', err.message);
    res.status(503).json({ error: 'Branch users are temporarily unavailable.' });
  }
});

app.post('/api/users', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can create users' });
    const { username, email, password, full_name, role, branch_id } = req.body;
    if (!username || !password || !full_name || !role) return res.status(400).json({ error: 'All fields are required' });
    const existing = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
    if (existing.rows.length > 0) return res.status(400).json({ error: 'Username already exists' });
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await pool.query(`INSERT INTO users (username, email, password, full_name, role, branch_id, is_active) VALUES ($1, $2, $3, $4, $5, $6, TRUE) RETURNING id, username, email, full_name, role, branch_id`, [username, email || null, hashedPassword, full_name, role, branch_id || null]);
    res.json({ success: true, data: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/users/:id', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can update users' });
    const id = req.params.id; const { full_name, email, role, branch_id, is_active, password } = req.body;
    let query = `UPDATE users SET full_name = $1, email = $2, role = $3, branch_id = $4, is_active = $5`;
    const params = [full_name, email || null, role, branch_id || null, is_active !== undefined ? is_active : true];
    let paramCount = 5;
    if (password) { paramCount++; const hashedPassword = await bcrypt.hash(password, 10); query += `, password = $${paramCount}`; params.push(hashedPassword); }
    paramCount++; query += ` WHERE id = $${paramCount} RETURNING id, username, email, full_name, role, branch_id, is_active`; params.push(id);
    const result = await pool.query(query, params);
    res.json({ success: true, data: result.rows[0] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/users/:id', authMiddleware, requireManualDeleteConfirmation, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can delete users' });
    const id = req.params.id;
    if (parseInt(id) === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' });
    const result = await pool.query(
      'UPDATE users SET is_active = FALSE, is_deleted = TRUE, deleted_at = NOW() WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE RETURNING id',
      [id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'User not found.' });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// 💾 BACKUP & RESTORE MODULE
// ==========================================
app.get('/api/backup/export', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can backup data' });
    console.log('📦 Starting full database backup...');
    await ensureBranchPaymentsSchema();
    const tables = ['branches', 'users', 'parties', 'customers', 'drivers', 'vehicles', 'freight_rates', 'materials', 'routes', 'consignments', 'bill_book', 'document_series', 'bill_items', 'ca_bill_manual_overrides', 'bill_clear_entries', 'money_receipts', 'party_ledger', 'expenses', 'claims', 'commissions', 'audit_logs', 'gate_passes', 'gadi_challans', 'trips', 'rate_contracts', 'manifests', 'manifest_items', 'pod_records', 'branch_payments', 'branch_ledger'];
    const backupData = { backup_date: new Date().toISOString(), software_version: '6.0', taken_by: req.user.username, data: {} };
    for (const table of tables) {
      try {
        const result = await pool.query(`SELECT * FROM ${table}`);
        backupData.data[table] = result.rows;
        console.log(`  ✅ Backed up ${table}: ${result.rows.length} records`);
      } catch (err) {
        console.warn(`  ⚠️ Skipped ${table}:`, err.message);
        backupData.data[table] = [];
      }
    }
    res.json({ success: true, message: 'Backup generated successfully', data: backupData });
  } catch (err) {
    console.error('Backup error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/backup/import', authMiddleware, async (req, res) => {
  let client;
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can restore data' });
    const backupData = req.body.data;
    await ensureBranchPaymentsSchema();
    const backupTables = ['branches', 'users', 'parties', 'customers', 'drivers', 'vehicles', 'freight_rates', 'materials', 'routes', 'consignments', 'bill_book', 'document_series', 'bill_items', 'bill_clear_entries', 'money_receipts', 'party_ledger', 'expenses', 'claims', 'commissions', 'audit_logs', 'gate_passes', 'gadi_challans', 'trips', 'rate_contracts', 'manifests', 'manifest_items', 'pod_records', 'branch_payments', 'branch_ledger'];
    if (!backupData || !backupData.data || typeof backupData.data !== 'object' || Array.isArray(backupData.data)) {
      return res.status(400).json({ error: 'Invalid backup file format' });
    }

    const entries = Object.entries(backupData.data);
    for (const [table, rows] of entries) {
      if (!backupTables.includes(table)) {
        return res.status(400).json({ error: `Backup contains an unsupported table: ${table}` });
      }
      if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
        return res.status(400).json({ error: `Backup rows for ${table} must be objects` });
      }
    }

    client = await pool.connect();
    await client.query('BEGIN');
    const insertedByTable = {};
    let totalInserted = 0;
    let totalSkipped = 0;

    for (const [table, rows] of entries) {
      if (rows.length === 0) continue;
      const columnResult = await client.query(
        'SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1',
        [table]
      );
      const availableColumns = new Set(columnResult.rows.map(row => row.column_name));
      if (availableColumns.size === 0) {
        throw new Error(`Cannot restore ${table}: table is unavailable in this database.`);
      }

      let insertedForTable = 0;
      const quotedTable = `"${table.replace(/"/g, '""')}"`;
      for (const row of rows) {
        const columns = Object.keys(row);
        if (columns.length === 0 || columns.some(column => !availableColumns.has(column))) {
          throw new Error(`Backup contains invalid columns for ${table}.`);
        }

        const quotedColumns = columns.map(column => `"${column.replace(/"/g, '""')}"`).join(', ');
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
        const result = await client.query(
          `INSERT INTO ${quotedTable} (${quotedColumns}) VALUES (${placeholders}) ON CONFLICT DO NOTHING RETURNING 1`,
          columns.map(column => row[column])
        );
        insertedForTable += result.rowCount;
      }

      if (insertedForTable > 0 && availableColumns.has('id')) {
        const sequenceResult = await client.query(
          'SELECT pg_get_serial_sequence($1, $2) AS sequence_name',
          [table, 'id']
        );
        if (sequenceResult.rows[0].sequence_name) {
          await client.query(
            `SELECT setval(pg_get_serial_sequence($1, 'id'), GREATEST(COALESCE(MAX(id), 1), COALESCE((SELECT last_value FROM pg_sequences WHERE schemaname = current_schema() AND sequencename = split_part(pg_get_serial_sequence($1, 'id'), '.', 2)), 1)), true) FROM ${quotedTable}`,
            [table]
          );
        }
      }

      const skippedForTable = rows.length - insertedForTable;
      insertedByTable[table] = { inserted: insertedForTable, skipped: skippedForTable };
      totalInserted += insertedForTable;
      totalSkipped += skippedForTable;
    }

    await client.query('COMMIT');
    res.json({
      success: true,
      message: `Restore completed without deleting or changing existing records. Added ${totalInserted} records; skipped ${totalSkipped} existing records.`,
      inserted: totalInserted,
      skipped: totalSkipped,
      tables: insertedByTable,
    });
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        console.error('Backup restore rollback failed:', rollbackErr.message);
      }
    }
    console.error('Restore error:', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    client?.release();
  }
});

// ==========================================
// 🔧 MIGRATION: Fix existing branches (one-time)
// ==========================================
app.post('/api/migrate/fix-branches', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const branches = await pool.query(`SELECT id, branch_name, incharge_name FROM branches WHERE url_slug IS NULL OR incharge_username IS NULL`);
    let fixed = 0;
    for (const branch of branches.rows) {
      const slug = branch.branch_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      const username = `incharge_${slug}`;
      await pool.query(`UPDATE branches SET url_slug = $1, incharge_username = $2 WHERE id = $3`, [slug, username, branch.id]);
      fixed++;
    }
    res.json({ success: true, fixed, message: `${fixed} branches fixed!` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// BILL NUMBER GENERATION ENDPOINTS
// ==========================================
app.get('/api/bills/next-number', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) return res.json({ bill_no: 'BTC/BILL/00001', fallback: true, branch_required: true });
    const next = await getBranchDocumentNumber(pool, branchId, 'bill');
    res.json({ ...next, bill_no: next.number });
  } catch (err) {
    console.error('Bill number query failed; returning the first serial as a fallback:', err.message);
    res.json({ bill_no: 'BTC/BILL/00001', fallback: true });
  }
});

app.get('/api/next-bill', authMiddleware, async (req, res) => {
  try {
    const branchId = await resolveRequestBranchId(req, res);
    if (branchId === undefined) return;
    if (!branchId) return res.json({ bill_no: 'BTC/BILL/00001', fallback: true, branch_required: true });
    const next = await getBranchDocumentNumber(pool, branchId, 'bill');
    res.json({ ...next, bill_no: next.number });
  } catch (error) {
    console.error('Bill number query failed; returning the first serial:', error.message);
    res.json({ bill_no: 'BTC/BILL/00001', fallback: true });
  }
});

app.get('/api/next-challan', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(MAX(SUBSTRING(challan_no FROM '[0-9]+$')::BIGINT), 0) AS last_serial FROM gadi_challans WHERE challan_no LIKE 'BTC/CH/%'`
    );
    res.json({ challan_no: `BTC/CH/${String(Number(result.rows[0].last_serial) + 1).padStart(5, '0')}` });
  } catch (error) {
    console.error('Challan number query failed; returning the first serial:', error.message);
    res.json({ challan_no: 'BTC/CH/00001', fallback: true });
  }
});

app.get('/api/next-gatepass', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(MAX(SUBSTRING(pass_no FROM '[0-9]+$')::BIGINT), 0) AS last_serial FROM gate_passes WHERE pass_no LIKE 'BTC/GP/%'`
    );
    res.json({ pass_no: `BTC/GP/${String(Number(result.rows[0].last_serial) + 1).padStart(5, '0')}` });
  } catch (error) {
    console.error('Gate pass number query failed; returning the first serial:', error.message);
    res.json({ pass_no: 'BTC/GP/00001', fallback: true });
  }
});

app.get('/api/next-memo', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(MAX(SUBSTRING(mr_no FROM '[0-9]+$')::BIGINT), 0) AS last_serial FROM money_receipts WHERE mr_no LIKE 'BTC/MEMO/%'`
    );
    res.json({ mr_no: `BTC/MEMO/${String(Number(result.rows[0].last_serial) + 1).padStart(5, '0')}` });
  } catch (error) {
    console.error('Memo number query failed; returning the first serial:', error.message);
    res.json({ mr_no: 'BTC/MEMO/00001', fallback: true });
  }
});

// ✅ FIX 5: global error handler - sab routes ke BAAD
app.use((err, req, res, next) => {
  console.error('Unhandled error:', req.method, req.originalUrl, err.message);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

// ==========================================
// START SERVER
// ==========================================
async function ensureAdminUser() {
  try {
    const username = process.env.INITIAL_ADMIN_USERNAME;
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    const email = process.env.INITIAL_ADMIN_EMAIL || null;
    if (!username || !password) {
      console.warn('Initial admin bootstrap skipped: set INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD to create one.');
      return;
    }
    const existingAdmin = await pool.query(
      `SELECT id FROM users WHERE LOWER(role) = 'admin' LIMIT 1`
    );
    if (existingAdmin.rows.length > 0) {
      console.info('Initial admin bootstrap skipped because an admin account already exists.');
      return;
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    await pool.query(
      `INSERT INTO users (username, password, email, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, TRUE)`,
      [username, hashedPassword, email, 'Administrator', 'admin']
    );
  } catch (err) { console.error('Admin setup error:', err.message); }
}

async function startServer() {
  if (pool && databaseUrl && missingEnv.length === 0 && !invalidDatabaseUrl) {
    try {
      await pool.query('SELECT 1');
      await runMigrations();
      await ensureAdminUser();
    } catch (error) {
      console.warn(`Database unavailable during startup; starting API without database access: ${error.message}`);
    }
  } else {
    console.warn('Database migrations and admin bootstrap skipped until a PostgreSQL connection URL and JWT_SECRET are configured correctly.');
  }
  app.listen(PORT, () => console.log(`Bharat Transport TMS v6.0 running on port ${PORT}`));
}

if (!process.env.VERCEL && require.main === module) {
  startServer();
}

module.exports = app;
