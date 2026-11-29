const BRANCH_RECORD_ROUTES = [
  {
    pattern: /^\/api\/consignments\/(\d+)$/,
    table: 'consignments',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/bills\/([^/]+)$/,
    table: 'bill_book',
    column: 'id',
    key: 1,
    byBillNumber: true
  },
  {
    pattern: /^\/api\/mr\/(\d+)$/,
    table: 'money_receipts',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/claims\/(\d+)$/,
    table: 'claims',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/gadi-challan\/(\d+)$/,
    table: 'gadi_challans',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/trips\/(\d+)$/,
    table: 'trips',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/rates\/(\d+)$/,
    table: 'rate_contracts',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/eway-bills\/(\d+)$/,
    table: 'consignments',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/drivers\/(\d+)$/,
    table: 'drivers',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/vehicles\/(\d+)$/,
    table: 'vehicles',
    column: 'id',
    key: 1
  },
  {
    pattern: /^\/api\/customers\/(\d+)$/,
    table: 'customers',
    column: 'id',
    key: 1
  }
]

const BRANCH_ROUTE_PATTERNS = [
  /^\/api\/dashboard\/stats$/,
  /^\/api\/dashboard\/monthly-stats$/,
  /^\/api\/dashboard\/pending-amount$/,
  /^\/api\/dashboard\/recent$/,
  /^\/api\/dashboard\/top-parties$/,
  /^\/api\/dashboard\/cleared-amount$/,
  /^\/api\/document-series(?:\/.*)?$/,
  /^\/api\/stock(?:\/.*)?$/,
  /^\/api\/stationery-stock(?:\/.*)?$/,
  /^\/api\/branches(?:\/.*)?$/,
  /^\/api\/auth\/me$/,
  /^\/api\/consignments(?:\/.*)?$/,
  /^\/api\/bilty-list$/,
  /^\/api\/next-(?:lr|bill|challan|gatepass|memo)$/,
  /^\/api\/pod(?:\/.*)?$/,
  /^\/api\/ledger(?:\/.*)?$/,
  /^\/api\/outstanding$/,
  /^\/api\/expenses(?:\/.*)?$/,
  /^\/api\/claims(?:\/.*)?$/,
  /^\/api\/commissions(?:\/.*)?$/,
  /^\/api\/bills(?:\/.*)?$/,
  /^\/api\/bill-list$/,
  /^\/api\/mr(?:\/.*)?$/,
  /^\/api\/gate-pass(?:\/.*)?$/,
  /^\/api\/gadi-challan(?:\/.*)?$/,
  /^\/api\/manifests(?:\/.*)?$/,
  /^\/api\/trips(?:\/.*)?$/,
  /^\/api\/rates(?:\/.*)?$/,
  /^\/api\/rates\/calculate$/,
  /^\/api\/accounts\/summary$/,
  /^\/api\/accounts\/tds-register$/,
  /^\/api\/branch\/users$/,
  /^\/api\/parties(?:\/.*)?$/,
  /^\/api\/customers(?:\/.*)?$/,
  /^\/api\/drivers(?:\/.*)?$/,
  /^\/api\/vehicles(?:\/.*)?$/,
  /^\/api\/vehicles\/expiring$/,
  /^\/api\/eway-bills(?:\/.*)?$/,
  /^\/api\/branch-payments(?:\/.*)?$/
]

const BRANCH_READ_ONLY_PATTERNS = [
  /^\/api\/parties$/,
  /^\/api\/customers(?:\/\d+)?$/
]

function getRecordRoute(path) {
  for (const route of BRANCH_RECORD_ROUTES) {
    const match = path.match(route.pattern)
    if (match) return { ...route, value: match[route.key] }
  }
  return null
}

function branchIdsMatch(value, branchId) {
  if (value === undefined || value === null || value === '') return true
  return Number.isSafeInteger(Number(value)) && Number(value) === branchId
}

function createBranchAccessMiddleware(pool) {
  return async function branchAccessMiddleware(req, res, next) {
    const branchId = Number(req.user?.branch_id)
    let branchSlug = req.user?.branch_slug || req.user?.branch || req.user?.branch_code || null
    if (typeof branchSlug === 'string') branchSlug = branchSlug.toLowerCase()

    if (!Number.isSafeInteger(branchId) || branchId < 1) {
      return res.status(403).json({ error: 'Branch access is not valid for this session.' })
    }

    if (branchSlug && req.headers['x-branch-slug'] && req.headers['x-branch-slug'].toLowerCase() !== branchSlug) {
      return res.status(403).json({ error: 'This session is not authorized for the requested branch.' })
    }

    if (!BRANCH_ROUTE_PATTERNS.some((pattern) => pattern.test(req.path))) {
      return res.status(403).json({ error: 'This endpoint is not available to branch staff.' })
    }
    if (
      req.path.startsWith('/api/stationery-stock') &&
      !((req.method === 'GET' && [
        '/api/stationery-stock',
        '/api/stationery-stock/branch',
        '/api/stationery-stock/branch-history'
      ].includes(req.path)) ||
        (req.method === 'POST' && [
          '/api/stationery-stock/request',
          '/api/stationery-stock/branch-self-update'
        ].includes(req.path)))
    ) {
      return res.status(403).json({ error: 'Branch staff can only view stock and submit stationery requests.' })
    }
    if (req.method !== 'GET' && BRANCH_READ_ONLY_PATTERNS.some((pattern) => pattern.test(req.path))) {
      return res.status(403).json({ error: 'Branch staff can view shared party and customer records but cannot change them.' })
    }

    if (!branchIdsMatch(req.query?.branch_id, branchId) || !branchIdsMatch(req.body?.branch_id, branchId)) {
      return res.status(403).json({ error: 'You can only access data assigned to your branch.' })
    }
    if (
      branchSlug &&
      ((req.query?.branch && String(req.query.branch).toLowerCase() !== branchSlug) ||
      (req.body?.branch && String(req.body.branch).toLowerCase() !== branchSlug) ||
      (req.body?.branchSlug && String(req.body.branchSlug).toLowerCase() !== branchSlug))
    ) {
      return res.status(403).json({ error: 'You can only access data assigned to your branch.' })
    }

    try {
      const branchResult = await pool.query(
        `SELECT id, branch_code, url_slug
         FROM branches
         WHERE id = $1
           AND COALESCE(is_active, TRUE) = TRUE
           AND COALESCE(branch_login_enabled, TRUE) = TRUE`,
        [branchId]
      );
      const branch = branchResult.rows[0]
      if (!branch) return res.status(401).json({ error: 'Branch access has been disabled.' })
      if (branchSlug && branch.url_slug && String(branch.url_slug).toLowerCase() !== branchSlug) {
        // slug mismatch - use DB slug as truth, don't block
        branchSlug = String(branch.url_slug).toLowerCase()
      }
      if (
        (req.query?.branch_code && String(req.query.branch_code).toUpperCase() !== String(branch.branch_code).toUpperCase()) ||
        (req.body?.branch_code && String(req.body.branch_code).toUpperCase() !== String(branch.branch_code).toUpperCase())
      ) {
        return res.status(403).json({ error: 'You can only access data assigned to your branch.' })
      }

      req.user.branch_id = branchId
      req.user.branch_code = branch.branch_code
      req.user.branch_slug = branch.url_slug || branchSlug
      if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
        req.body.branch_id = branchId
        if (Object.prototype.hasOwnProperty.call(req.body, 'branch_code')) {
          req.body.branch_code = branch.branch_code
        }
      }

      const recordRoute = req.path === '/api/bills/last-serial' ? null : getRecordRoute(req.path)
      if (recordRoute) {
        const column = recordRoute.byBillNumber && !/^\d+$/.test(recordRoute.value) ? 'bill_no' : recordRoute.column
        const result = await pool.query(
          `SELECT branch_id FROM ${recordRoute.table} WHERE ${column} = $1`,
          [recordRoute.value]
        )
        if (!result.rows[0]) return res.status(404).json({ error: 'Record not found.' })
        if (Number(result.rows[0].branch_id) !== branchId) {
          return res.status(403).json({ error: 'You can only access data assigned to your branch.' })
        }
      }

      const relatedLrNumbers = []
      if (req.path === '/api/pod' || req.path === '/api/claims' || req.path === '/api/gadi-challan') {
        if (req.body?.lr_no) relatedLrNumbers.push(req.body.lr_no)
      }
      if (req.path === '/api/manifests' && typeof req.body?.lr_nos === 'string') {
        relatedLrNumbers.push(...req.body.lr_nos.split(',').map((value) => value.trim()).filter(Boolean))
      }
      if (req.path === '/api/bills' || /^\/api\/bills\/\d+$/.test(req.path)) {
        if (Array.isArray(req.body?.items)) {
          relatedLrNumbers.push(...req.body.items.map((item) => item?.lr_no).filter(Boolean))
        }
        if (typeof req.body?.lr_nos === 'string') {
          relatedLrNumbers.push(...req.body.lr_nos.split(',').map((value) => value.trim()).filter(Boolean))
        }
      }

      for (const lrNo of new Set(relatedLrNumbers)) {
        const result = await pool.query(
          'SELECT id FROM consignments WHERE lr_no = $1 AND branch_id = $2',
          [lrNo, branchId]
        )
        if (!result.rows.length) {
          return res.status(403).json({ error: 'Referenced bilty does not belong to your branch.' })
        }
      }

      if (req.path === '/api/mr') {
        const references = [
          ['consignments', 'id', req.body?.bilty_id],
          ['consignments', 'lr_no', req.body?.bilty_lr_no],
          ['bill_book', 'id', req.body?.bill_id],
          ['bill_book', 'bill_no', req.body?.bill_no]
        ]
        for (const [table, column, value] of references) {
          if (value === undefined || value === null || value === '') continue
          const result = await pool.query(
            `SELECT id FROM ${table} WHERE ${column} = $1 AND branch_id = $2`,
            [value, branchId]
          )
          if (!result.rows.length) {
            return res.status(403).json({ error: 'Referenced record does not belong to your branch.' })
          }
        }
      }

      return next()
    } catch (err) {
      console.error('Branch access check failed:', err)
      return res.status(500).json({ error: 'Unable to verify branch data access.' })
    }
  }
}

module.exports = createBranchAccessMiddleware
