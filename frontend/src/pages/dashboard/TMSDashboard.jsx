import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import {
  Activity, ArrowDownToLine, Bell, Calculator, CheckCircle2, ChevronDown, FilePlus2,
  LogOut, Receipt, Search, Truck, Wallet, X
} from 'lucide-react'
import api, { branchAPI, dashboardAPI } from '../../api'
import { useAuth } from '../../AuthContext'
import toast from 'react-hot-toast'
import MonthlyStatsCharts from '../../components/MonthlyStatsCharts'
import BranchPaymentStatus from '../../components/BranchPaymentStatus'

const navigation = [
  {
    label: 'Dashboard',
    items: [
      { label: 'Dashboard Overview', path: 'dashboard' },
      { label: "Today's Booking", path: 'bookings/list?filter=today' },
      { label: "This Month's Booking", path: 'bookings/list?filter=month' },
      { label: 'Refresh Dashboard Data', action: 'refresh' }
    ]
  },
  {
    label: 'Bookings',
    items: [
      { label: 'New Bilty', path: 'bilty-entry' },
      { label: 'Consignments', path: 'consignments' },
      { label: 'Bilty Print / LR Print', path: 'bilty-print' },
      { label: 'Booking List', path: 'bookings/list' },
      { label: 'Gate Pass', path: 'gate-pass' },
      { label: 'Branch Transfer', path: 'branch-transfer' },
      { label: 'LR Tracking', path: 'track' },
      { label: 'E-Way Bills', path: 'eway-bills' },
      { label: 'Freight Calculator', path: 'freight-calculator' }
    ]
  },
  {
    label: 'Fleet & Drivers',
    items: [
      { label: 'Gadi Challan', path: 'gadi-challan' },
      { label: 'Vehicle Master', path: 'vehicle' },
      { label: 'Driver Master', path: 'driver' },
      { label: 'Vehicle Tracking', path: 'vehicle-tracking' },
      { label: 'Vehicle Challan History', path: 'vehicle-challan-list' },
      { label: 'Fleet Status', path: 'fleet-status' },
      { label: 'Document Expiry Alerts', path: 'vehicles/expiring' },
      { label: 'Trip Management', path: 'trips' }
    ]
  },
  {
    label: 'Operations',
    items: [
      { label: 'Gate Pass', path: 'gate-pass' },
      { label: 'Gate Pass List', path: 'gate-pass-list' },
      { label: 'Branch Transfer', path: 'branch-transfer' },
      { label: 'Branch Transfer List', path: 'branch-transfer-list' },
      { label: 'Manifest / Transit', path: 'manifests' },
      { label: 'Tracking', path: 'track' }
    ]
  },
  {
    label: 'Delivery',
    items: [
      { label: 'POD Entry', path: 'pod' },
      { label: 'Delivery Entry', path: 'delivery' },
      { label: 'POD Upload', path: 'pod-upload' },
      { label: 'Pending Delivery', path: 'pending-delivery' },
      { label: 'POD Register', path: 'pod-list' },
      { label: 'POD Report', path: 'pod-report' },
      { label: 'Delivery Report', path: 'delivery-report' },
      { label: 'POD Viewer', path: 'pod-view' },
      { label: 'Public POD View', path: 'public-pod-view' }
    ]
  },
  {
    label: 'Customers & Parties',
    items: [
      { label: 'Party Master', path: 'party-master' },
      { label: 'Customer Directory', path: 'customers' },
      { label: 'Create Party', path: 'party/new', adminOnly: true },
      { label: 'Customer Ledger', path: 'customer-ledger' },
      { label: 'Party Wise Report', path: 'party-wise-report' },
      { label: 'Rate Contracts', path: 'rates' }
    ]
  },
  {
    label: 'Billing & Invoices',
    items: [
      { label: 'Bill Entry', path: 'bill-entry' },
      { label: 'Bill List', path: 'bill-list' },
      { label: 'Bill Print', path: 'bill-print' },
      { label: 'Bill Register', path: 'bills' },
      { label: 'To Pay Report', path: 'to-pay-report' }
    ]
  },
  {
    label: 'Payments',
    items: [
      { label: 'Payment Entry', path: 'payment-entry' },
      { label: 'Money Receipt', path: 'money-receipt' },
      { label: 'Create Money Receipt', path: 'mr/create' },
      { label: 'Outstanding Report', path: 'outstanding' },
      { label: 'Paid Report', path: 'paid-report' },
      { label: 'Day Book', path: 'day-book' }
    ]
  },
  {
    label: 'Accounts & Finance',
    items: [
      { label: 'Ledger', path: 'ledger' },
      { label: 'Profit Report', path: 'profit-report' },
      { label: 'Stock Report', path: 'stock-report' },
      { label: 'Branch Wise Report', path: 'branch-wise-report' },
      { label: 'All Reports', path: 'all-reports' },
      { label: 'Daily Expenses', path: 'expenses' },
      { label: 'TDS Register', path: 'accounts/tds-register' },
      { label: 'Commissions', path: 'commissions' },
      { label: 'Claims', path: 'claims' }
    ]
  }
]

const adminQuickActions = [
  { label: 'New Bilty', path: 'bilty-entry', icon: FilePlus2, color: 'bg-blue-600 hover:bg-blue-700' },
  { label: 'New Bill', path: 'bill-entry', icon: Receipt, color: 'bg-blue-600 hover:bg-blue-700' },
  { label: 'Money Receipt', path: 'money-receipt', icon: Wallet, color: 'bg-purple-600 hover:bg-purple-700' },
  { label: 'Vehicle Challan', path: 'gadi-challan', icon: Truck, color: 'bg-emerald-600 hover:bg-emerald-700' },
  { label: 'Freight Calculator', path: 'freight-calculator', icon: Calculator, color: 'bg-slate-600 hover:bg-slate-700' },
  { label: 'Gate Pass', path: 'gate-pass', icon: FilePlus2, color: 'bg-cyan-600 hover:bg-cyan-700' },
  { label: 'Delivery Entry', path: 'delivery', icon: FilePlus2, color: 'bg-teal-600 hover:bg-teal-700' },
  { label: 'Branch Transfer', path: 'branch-transfer', icon: Truck, color: 'bg-indigo-600 hover:bg-indigo-700' },
  { label: 'Party Master', path: 'party-master', icon: Receipt, color: 'bg-violet-600 hover:bg-violet-700' },
  { label: 'Vehicle Master', path: 'vehicle', icon: Truck, color: 'bg-emerald-700 hover:bg-emerald-800' },
  { label: 'Reports', path: 'reports', icon: Activity, color: 'bg-slate-700 hover:bg-slate-800' },
  { label: 'Backup', path: 'backup', icon: ArrowDownToLine, color: 'bg-rose-600 hover:bg-rose-700', adminOnly: true },
  { label: 'User Management', path: 'user-management', icon: Wallet, color: 'bg-purple-700 hover:bg-purple-800' }
]

const administrationMenus = {
  admin: {
    label: 'Administration',
    items: [
      { label: 'Branch Management', path: 'admin/branches' },
      { label: 'Global User Management', path: 'admin/users' },
      { label: 'Backup & Restore', path: 'admin/backup' },
      { label: 'Stationery Stock Management', path: 'admin/stationery-stock' },
      { label: 'System Settings', path: 'admin/settings' },
      { label: 'Audit Logs', path: 'admin/audit' },
      { label: 'Database Management', path: 'admin/database' },
      { label: 'All Branches Data View', path: 'admin/all-branches' },
      { label: 'Branch Portal Management', path: 'branch-portal' },
      { label: 'Branch Ledger', path: 'branch-payments/summary' },
      { label: 'Role Management', path: 'admin/users' }
    ]
  },
  branch: {
    label: 'Administration',
    items: [
      { label: 'Branch User Management', path: 'user-management' },
      { label: 'Branch Stationery Stock', path: 'stationery-stock' },
      { label: 'Branch Settings', path: 'settings' }
    ]
  }
}

const stationeryTypes = [
  { label: 'BILTY', matches: ['bilty', 'lr'] },
  { label: 'BILLING', matches: ['billing', 'bill'] },
  { label: 'MR', matches: ['mr', 'money_receipt'] },
  { label: 'GADI_CHALLAN', matches: ['gadi_challan', 'challan'] }
]

const valueOrZero = (value) => Number(value || 0)
const money = (value) => `₹${valueOrZero(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const number = (value) => valueOrZero(value).toLocaleString('en-IN')

function biltyAmountOf(r) {
  if (!r) return 0
  const direct = Number(r.grand_total ?? r.total_amount ?? r.total ?? r.amount ?? 0)
  if (direct > 0) return direct
  const sum = ['freight','aoc_amount','eov_charges','cover_charges','material_mgmt_ch','collection_charges','door_dly_charges','pass_cc_charges','enroute_charges','statistical_charges','misc_charges'].reduce((s, f) => s + (Number(r[f]) || 0), 0)
  return sum
}
function isBiltyCleared(r) {
  if (!r) return false
  const ps = String(r.payment_status || r.paymentStatus || '').toLowerCase()
  const st = String(r.status || '').toLowerCase()
  if (r.is_cleared === true || r.cleared === true || r.isCleared === true) return true
  if (ps === 'paid' || ps === 'cleared' || ps === 'clear') return true
  if (st === 'cleared' || st === 'paid' || st === 'delivered_paid') return true
  return false
}
function biltyDateKey(v) {
  const d = new Date(v || '')
  if (isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
}
function displayDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : (value || '—')
}
function todayKey() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
}

function branchLabel(branch) {
  return (branch || 'Branch')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function getData(response) {
  return response?.data?.data || response?.data || {}
}

function normalizeBranch(v) {
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}
function isRowForCurrentBranch(row, branchSlug, activeBranch) {
  if (!branchSlug || branchSlug === 'global') return true
  if (!row || typeof row !== 'object') return false
  const want = normalizeBranch(branchSlug)
  const wantCode = normalizeBranch(activeBranch?.branch_code || '')
  const wantName = normalizeBranch(activeBranch?.branch_name || '')
  const candidates = [
    row.branch_slug, row.branchSlug, row.branch_code, row.branchCode,
    row.branch, row.branch_name, row.branchName, row.branch_id, row.branchId
  ].filter((x) => x !== undefined && x !== null && String(x).trim() !== '')
  // FIX: Purana data - Branch khali hai to ye Purana Row hai, DIKHAO, chhupao mat. Pehle yaha false tha, isliye purana data gayab ho raha tha.
  if (candidates.length === 0) return true
  if (activeBranch?.id && candidates.some((c) => String(c) === String(activeBranch.id))) return true
  return candidates.some((c) => {
    const n = normalizeBranch(c)
    return n === want || (wantCode && n === wantCode) || (wantName && n === wantName)
  })
}
function dashboardCacheKey(branchSlug, userId) {
  const b = branchSlug && branchSlug !== 'global' ? `branch_${String(branchSlug).toLowerCase().replace(/[^a-z0-9]/g,'_')}` : 'admin_global'
  const u = userId ? `_${String(userId)}` : ''
  return `btc_dashboard_cache_${b}${u}`
}
function loadDashboardCache(branchSlug, userId) {
  try {
    const raw = localStorage.getItem(dashboardCacheKey(branchSlug, userId))
    if (!raw) return null
    const obj = JSON.parse(raw)
    if (!obj || !obj.data) return null
    return obj
  } catch (e) { return null }
}
function saveDashboardCache(branchSlug, userId, payload) {
  try {
    localStorage.setItem(dashboardCacheKey(branchSlug, userId), JSON.stringify({ at: Date.now(), data: payload }))
  } catch (e) {}
}

export default function TMSDashboard({ branch }) {
  const { currentUser, logout } = useAuth()
  const routeParams = useParams()
  const navigate = useNavigate()
  const branchSlug = branch && branch !== 'global'
    ? branch
    : routeParams.branchSlug || routeParams.branchCode || ''
  const isBranchDashboard = Boolean(branchSlug && branchSlug !== 'global')
  const isAdminUser = currentUser?.role === 'admin'
  const canClearPending = ['admin', 'manager'].includes(String(currentUser?.role || '').toLowerCase())
  const canAdminViewBranch = isBranchDashboard && isAdminUser
  const [stats, setStats] = useState(null)
  const [monthlyStats, setMonthlyStats] = useState({ bills: [], bilties: [] })
  const [monthlyStatsError, setMonthlyStatsError] = useState('')
  const [stock, setStock] = useState([])
  const [pendingRows, setPendingRows] = useState([])
  const [pendingError, setPendingError] = useState('')
  const [pendingToClear, setPendingToClear] = useState(null)
  const [clearingPending, setClearingPending] = useState(false)
  const [billTab, setBillTab] = useState('pending')
  const [clearedBills, setClearedBills] = useState([])
  const [clearedError, setClearedError] = useState('')
  const [allBills, setAllBills] = useState([])
  const [billBoxTab, setBillBoxTab] = useState('pending')
  const [billToClear, setBillToClear] = useState(null)
  const [clearingBill, setClearingBill] = useState(false)
  const [receivingBillId, setReceivingBillId] = useState(null)
  const [billToReceive, setBillToReceive] = useState(null)
  const [paymentReceivedDate, setPaymentReceivedDate] = useState('')
  const [paymentMode, setPaymentMode] = useState('')
  const [billClearSearch, setBillClearSearch] = useState('')
  const [viewBill, setViewBill] = useState(null)
  const [branches, setBranches] = useState([])
  const [statsUnavailable, setStatsUnavailable] = useState(false)
  const [activeMenu, setActiveMenu] = useState('')
  const [loading, setLoading] = useState(true)
  const [trackNumber, setTrackNumber] = useState('')
  const [trackResult, setTrackResult] = useState(null)
  const [trackError, setTrackError] = useState('')
  const [showNotifications, setShowNotifications] = useState(false)
  const [showProfileMenu, setShowProfileMenu] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [branchSession, setBranchSession] = useState(null)
  const [documentSeriesStatus, setDocumentSeriesStatus] = useState([])
  const isAdmin = isAdminUser && !isBranchDashboard
  const menuItems = [
    ...navigation,
    ...(isAdmin ? [administrationMenus.admin] : isBranchDashboard ? [administrationMenus.branch] : [])
  ]
  const quickActions = isAdmin
    ? adminQuickActions
    : adminQuickActions.filter((item) => !item.adminOnly && (isBranchDashboard || item.path !== 'user-management'))

  useEffect(() => {
    if (!isBranchDashboard) return
    try {
      const session = JSON.parse(localStorage.getItem('branch_session') || 'null')
      if (!session?.token || session.branch?.url_slug !== branchSlug) {
        if (currentUser?.role !== 'admin' && currentUser?.branch_slug === branchSlug) {
          setBranchSession({
            token: localStorage.getItem('token'),
            branch: {
              id: currentUser.branch_id,
              url_slug: currentUser.branch_slug,
              branch_name: currentUser.branch_name
            }
          })
        } else {
          setBranchSession(false)
        }
        return
      }
      setBranchSession(session)
    } catch (error) {
      console.error('Unable to read the saved branch session:', error)
      setBranchSession(false)
    }
  }, [branchSlug, currentUser, isBranchDashboard])

    useEffect(() => {
    if (!isAdminUser) return
    let active = true
    const parseBranches = (resp) => {
      const d = resp?.data ?? resp ?? {}
      if (Array.isArray(d)) return d
      if (Array.isArray(d.data)) return d.data
      if (Array.isArray(d.branches)) return d.branches
      if (Array.isArray(d.rows)) return d.rows
      if (Array.isArray(d.data?.branches)) return d.data.branches
      if (Array.isArray(d.data?.rows)) return d.data.rows
      return []
    }
    const loadBranches = async () => {
      try {
        const res = await branchAPI.getAll()
        if (!active) return
        let list = parseBranches(res)
        if (list.length === 0) {
          try {
            const res2 = await api.get('/branches')
            list = parseBranches(res2)
          } catch (e2) {}
        }
        if (active) setBranches(list)
      } catch (error) {
        console.error('Unable to load branches for dashboard navigation:', error)
        if (active) setBranches([])
      }
    }
    loadBranches()
    return () => { active = false }
  }, [isAdminUser])

  useEffect(() => {
    if (!isBranchDashboard) {
      setDocumentSeriesStatus([])
      return undefined
    }
    let active = true
    api.get('/document-series/status', { params: { branch: branchSlug } })
      .then(response => {
        const rows = response.data?.data
        if (!Array.isArray(rows)) throw new Error('The server returned invalid document series data.')
        if (active) setDocumentSeriesStatus(rows)
      })
      .catch(error => {
        console.error('Unable to load branch document series on dashboard:', error)
        if (active) setDocumentSeriesStatus([])
      })
    return () => { active = false }
  }, [branchSlug, isBranchDashboard, refreshKey])

  // FIX: Agar branches list se activeBranch na mile to bhi khali mat chhodo - branchSlug se hi bana do, warna Admin Branch Dashboard atak jata tha
  const activeBranch = branchSession?.branch
    || branches.find((item) => item.url_slug === branchSlug || item.branch_code === branchSlug || item.slug === branchSlug)
    || (isBranchDashboard ? { id: null, url_slug: branchSlug, branch_code: branchSlug, branch_name: branchSlug } : undefined)

  useEffect(() => {
    if (isBranchDashboard && branchSession === null) return
    if (isBranchDashboard && !branchSession && !canAdminViewBranch) return
    if (canAdminViewBranch && !activeBranch) {
      setLoading(false)
      return
    }

    let active = true
    const statsBranchSlug = isBranchDashboard ? branchSlug : undefined
    const statsBranchId = isBranchDashboard ? activeBranch?.id : undefined
    const query = {}
    if (statsBranchSlug) query.branch = statsBranchSlug
    if (statsBranchId) query.branch_id = statsBranchId

    const isManualRefresh = refreshKey > 0
    const cached = !isManualRefresh ? loadDashboardCache(branchSlug, currentUser?.id || currentUser?.username) : null
    if (cached?.data) {
      const c = cached.data
      if (Array.isArray(c.stock)) setStock(c.stock)
      if (c.monthlyStats) setMonthlyStats(c.monthlyStats)
      if (Array.isArray(c.allBills)) setAllBills(c.allBills)
      setStatsUnavailable(false)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setStatsUnavailable(false)

    Promise.allSettled([
      dashboardAPI.getDashboardStats(statsBranchSlug, statsBranchId),
      api.get(isBranchDashboard ? '/stationery-stock' : '/stock', { params: query }),
      api.get('/dashboard/pending-amount', { params: query }),
      api.get('/dashboard/cleared-amount', { params: query }),
      dashboardAPI.getMonthlyStats(statsBranchSlug, statsBranchId),
      api.get('/bills', { params: query }),
      api.get('/consignments', { params: query }),
    ]).then((results) => {
      if (!active) return
      const [statsResult, stockResult, pendingResult, clearedResult, monthlyStatsResult, billsResult, consignmentsResult] = results
      let nextStats = null, nextStock = [], nextPending = [], nextCleared = [], nextMonthly = { bills: [], bilties: [] }, nextAllBills = []

      if (statsResult.status === 'fulfilled' && statsResult.value.data?.success !== false) {
        nextStats = getData(statsResult.value)
        setStats(nextStats)
        setStatsUnavailable(false)
      } else {
        if (!cached?.data) { setStats(null); setStatsUnavailable(true) }
      }
      if (stockResult.status === 'fulfilled') {
        const data = getData(stockResult.value)
        nextStock = Array.isArray(data) ? data : []
        setStock(nextStock)
      } else { if (!cached?.data) setStock([]) }
      if (pendingResult.status === 'fulfilled') {
        const data = getData(pendingResult.value)
        let rows = Array.isArray(data) ? data : []
        if (isBranchDashboard) {
          const withBranch = rows.filter((r) => r.branch_code || r.branch_slug || r.branch_name || r.branch_id || r.branch)
          if (withBranch.length > 0) rows = rows.filter((r) => isRowForCurrentBranch(r, branchSlug, activeBranch))
        }
        nextPending = rows
        setPendingError('')
      } else {
        console.error('Unable to load dashboard pending amounts:', pendingResult.reason)
        if (!cached?.data) { setPendingError(pendingResult.reason?.response?.data?.error || 'Pending amounts could not be loaded.') }
      }
      if (consignmentsResult?.status === 'fulfilled') {
        try {
          const rawC = consignmentsResult.value?.data || {}
          let cList = Array.isArray(rawC) ? rawC : (Array.isArray(rawC.data) ? rawC.data : (Array.isArray(rawC.consignments) ? rawC.consignments : (Array.isArray(rawC.rows) ? rawC.rows : [])))
          if (isBranchDashboard) {
            const withB = cList.filter((r) => r.branch_code || r.branch_slug || r.branch_name || r.branch_id || r.branch)
            if (withB.length > 0) cList = cList.filter((r) => isRowForCurrentBranch(r, branchSlug, activeBranch))
          }
          const seen = new Set(nextPending.map((r) => String(r.lr_no || r.lrNo || '').trim().toUpperCase()))
          const clearedSet = new Set()
          if (clearedResult?.status === 'fulfilled') {
            const cData = getData(clearedResult.value)
            const cRows = Array.isArray(cData) ? cData : []
            cRows.forEach((r) => clearedSet.add(String(r.lr_no || '').trim().toUpperCase()))
          }
          cList.forEach((r) => {
            const lr = String(r.lr_no || r.lrNo || '').trim().toUpperCase()
            if (!lr || seen.has(lr) || clearedSet.has(lr)) return
            if (isBiltyCleared(r)) return
            seen.add(lr)
            nextPending.push({ ...r, grand_total: biltyAmountOf(r) })
          })
          nextPending.sort((a, b) => new Date(b.lr_date || b.created_at || 0) - new Date(a.lr_date || a.created_at || 0))
        } catch (e) { console.warn('Consignments merge skip:', e) }
      }
      setPendingRows(nextPending)
      if (clearedResult.status === 'fulfilled') {
        const data = getData(clearedResult.value)
        let rows = Array.isArray(data) ? data : []
        if (isBranchDashboard) {
          const withBranch = rows.filter((r) => r.branch_code || r.branch_slug || r.branch_name || r.branch_id || r.branch)
          if (withBranch.length > 0) rows = rows.filter((r) => isRowForCurrentBranch(r, branchSlug, activeBranch))
        }
        nextCleared = rows
        setClearedBills(rows)
        setClearedError('')
      } else {
        console.error('Unable to load dashboard cleared amounts:', clearedResult.reason)
        if (!cached?.data) { setClearedBills([]); setClearedError(clearedResult.reason?.response?.data?.error || 'Cleared bills could not be loaded.') }
      }
      if (monthlyStatsResult.status === 'fulfilled') {
        const data = getData(monthlyStatsResult.value)
        nextMonthly = {
          bills: Array.isArray(data.bills) ? data.bills : [],
          bilties: Array.isArray(data.bilties) ? data.bilties : []
        }
        setMonthlyStats(nextMonthly)
        setMonthlyStatsError('')
      } else {
        console.error('Unable to load monthly dashboard statistics:', monthlyStatsResult.reason)
        if (!cached?.data) { setMonthlyStats({ bills: [], bilties: [] }); setMonthlyStatsError(monthlyStatsResult.reason?.response?.data?.error || 'Monthly statistics could not be loaded.') }
      }
      if (billsResult && billsResult.status === 'fulfilled') {
        const raw = billsResult.value?.data || {}
        let list = Array.isArray(raw) ? raw : (Array.isArray(raw.data) ? raw.data : (Array.isArray(raw.bills) ? raw.bills : (Array.isArray(raw.rows) ? raw.rows : [])))
        if (isBranchDashboard) {
          list = list.filter((b) => isRowForCurrentBranch(b, branchSlug, activeBranch))
        }
        nextAllBills = list
        setAllBills(list)
      } else {
        if (!cached?.data) setAllBills([])
      }

      if (statsResult.status === 'fulfilled' || pendingResult.status === 'fulfilled' || billsResult?.status === 'fulfilled') {
        saveDashboardCache(branchSlug, currentUser?.id || currentUser?.username, {
          stats: nextStats ?? null,
          stock: nextStock,
          pendingRows: nextPending,
          clearedBills: nextCleared,
          monthlyStats: nextMonthly,
          allBills: nextAllBills,
        })
      }
    }).finally(() => {
      if (active) setLoading(false)
    })

    return () => { active = false }
  }, [
    branchSlug, branchSession, isBranchDashboard, canAdminViewBranch,
    activeBranch, refreshKey
  ])

  if (isBranchDashboard && branchSession === false && !canAdminViewBranch) {
    return <Navigate to={`/branch-login/${encodeURIComponent(branchSlug)}`} replace />
  }

  const branchPath = (path) => {
    if (isBranchDashboard) {
      if (path.startsWith('bookings/list')) {
        return `/branch/${branchSlug}/consignments${path.includes('?') ? `?${path.split('?')[1]}` : ''}`
      }
      const moduleAliases = {
        'freight-calculator': 'rate-master',
        'party/new': 'party-entry',
        'mr/create': 'money-receipt/create',
        'party-master': 'party-master',
        vehicle: 'vehicle',
        'accounts/tds-register': 'accounts',
        'billing/pending': 'outstanding',
        'fleet/status': 'fleet-status',
        bills: 'bill-list',
        'branch-payments/summary': 'branch-payments-summary'
      }
      const modulePath = moduleAliases[path] || path
      return `/branch/${branchSlug}/${modulePath}`
    }
    if (path.startsWith('bookings/list')) {
      return `/bookings/list${path.includes('?') ? `?${path.split('?')[1]}` : ''}`
    }
    const globalAliases = {
      'bilty-entry': '/consignments/new',
      'bilty-print': '/bilty-print',
      'bill-entry': '/bill-entry',
      'bill-list': '/bills',
      'bill-print': '/bill-print',
      'money-receipt': '/mr',
      'mr/create': '/mr/create',
      'payment-entry': '/branch-payments',
      'party-master': '/parties',
      'party/new': '/party/new',
      vehicle: '/vehicles',
      driver: '/drivers',
      delivery: '/pod',
      'pod-upload': '/pod-upload',
      'public-pod-view': '/public/pod-view',
      'pending-delivery': '/pod',
      'pod-list': '/pod',
      'pod-report': '/pod',
      'delivery-report': '/reports',
      'party-wise-report': '/reports',
      'paid-report': '/reports',
      'day-book': '/accounts/summary',
      'profit-report': '/reports',
      'stock-report': '/stock',
      'branch-wise-report': '/reports',
      'all-reports': '/reports',
      'vehicle-challan-list': '/gadi-challan',
      'gate-pass-list': '/gate-pass',
      'branch-transfer': '/transit',
      'branch-transfer-list': '/transit',
      'fleet-status': '/fleet/status',
      'vehicle-tracking': '/track',
      'to-pay-report': '/outstanding',
      'customer-ledger': '/ledger',
      'freight-calculator': '/rates',
      'user-management': '/admin/users',
      backup: '/admin/backup',
      'stationery-stock': '/admin/stationery-stock',
      settings: '/admin/settings',
      'branch-portal': '/branch-portal',
      'branch-payments/summary': '/branch-payments/summary',
      'accounts/tds-register': '/accounts/tds-register',
      'admin/database': '/admin/database',
      // FIX: Admin me Bilty Amount wala card /billing/pending pe jata tha jo route hai hi nahi, isliye 404 aata tha. Ab /outstanding pe jayega.
      'billing/pending': '/outstanding'
    }
    if (globalAliases[path]) return globalAliases[path]
    return path === 'dashboard'
      ? '/dashboard'
      : `/${path}`
  }
  const title = isBranchDashboard
    ? branchLabel(branchSlug).toUpperCase()
    : isAdmin ? 'ADMIN' : currentUser?.branch_name || currentUser?.username || 'Dashboard'

  async function handleTrack(event) {
    event.preventDefault()
    if (!trackNumber.trim()) return
    setTrackError('')
    setTrackResult(null)
    try {
      const response = await api.get('/consignments/track', {
        params: { lr_no: trackNumber.trim() }
      })
      setTrackResult(response.data)
    } catch (error) {
      setTrackError(error.response?.data?.error || 'Unable to track this bilty.')
    }
  }

  async function clearPendingAmount() {
    if (!pendingToClear) return
    setClearingPending(true)
    const params = {}
    if (isBranchDashboard) {
      params.branch = branchSlug
      if (activeBranch?.id) params.branch_id = activeBranch.id
    }
    try {
      await api.patch(`/dashboard/pending-amount/${pendingToClear.id}`, {}, { params })
      setPendingRows((rows) => rows.filter((r) => r.id !== pendingToClear.id))
      toast.success(`Pending amount for ${pendingToClear.lr_no} cleared.`)
      setPendingToClear(null)
      setRefreshKey((key) => key + 1)
    } catch (error) {
      console.error('Unable to clear dashboard pending amount:', error)
      toast.error(error.response?.data?.error || 'Unable to clear this pending amount.')
    } finally {
      setClearingPending(false)
    }
  }

  async function clearBillAmount() {
    if (!billToClear) return
    setClearingBill(true)
    const params = {}
    if (isBranchDashboard) {
      params.branch = branchSlug
      if (activeBranch?.id) params.branch_id = activeBranch.id
    }
    try {
      try {
        await api.patch(`/bills/${billToClear.id}`, { net_balance: 0, balance_due: 0, payment_status: 'cleared', status: 'cleared' }, { params })
      } catch (e) {
        await api.patch(`/bills/${billToClear.id}/clear`, {}, { params })
      }
      setAllBills((prev) => prev.map((b) => String(b.id) === String(billToClear.id) ? { ...b, net_balance: 0, balance_due: 0, payment_status: 'cleared', status: 'cleared' } : b))
      toast.success(`Bill ${billToClear.bill_no || ''} cleared.`)
      setBillToClear(null)
      setRefreshKey((key) => key + 1)
    } catch (error) {
      console.error('Unable to clear bill:', error)
      toast.error(error.response?.data?.error || 'Unable to clear this bill.')
    } finally {
      setClearingBill(false)
    }
  }

  function openBillPaymentDialog(bill, entry) {
    setBillToReceive({
      ...bill,
      clearBiltyNo: entry?.lr_no || bill.lr_no || bill.bilty_no || '',
      clearPartyName: bill.party_name || bill.customer_name || entry?.consignor_name || entry?.consignee_name || ''
    })
    setPaymentReceivedDate(todayKey())
    setPaymentMode('')
  }

  async function confirmBillPaymentReceived() {
    if (!billToReceive?.id || !paymentReceivedDate) return
    setReceivingBillId(billToReceive.id)
    const params = {}
    if (isBranchDashboard) {
      params.branch = branchSlug
      if (activeBranch?.id) params.branch_id = activeBranch.id
    }
    try {
      const response = await api.post(`/bills/${billToReceive.id}/payment-received`, {
        payment_received_date: paymentReceivedDate,
        payment_mode: paymentMode || null
      }, { params })
      const updatedBill = response.data
      setAllBills((prev) => prev.map((item) => String(item.id) === String(billToReceive.id) ? { ...item, ...updatedBill } : item))
      setViewBill((prev) => prev && String(prev.id) === String(billToReceive.id) ? { ...prev, ...updatedBill } : prev)
      toast.success(`Bill ${billToReceive.bill_no || ''}: Bill Clear.`)
      setBillToReceive(null)
      setRefreshKey((key) => key + 1)
    } catch (error) {
      console.error('Unable to record received bill payment:', error)
      toast.error(error.response?.data?.error || 'Unable to record this bill payment.')
    } finally {
      setReceivingBillId(null)
    }
  }

  async function handleLogout() {
    const wasBranchDashboard = isBranchDashboard
    const wasBranchSlug = branchSlug
    const wasAdminViewingBranch = canAdminViewBranch
    await logout()
    sessionStorage.clear()
    if (wasBranchDashboard && !wasAdminViewingBranch && wasBranchSlug) {
      navigate(`/branch-login/${encodeURIComponent(wasBranchSlug)}`, { replace: true })
    } else {
      navigate('/login', { replace: true })
    }
  }

  function stockBalance(stationery) {
    const itemStock = stock.find((entry) => {
      const entryType = String(entry.book_type || entry.document_type || entry.documentType || entry.type || '').toLowerCase()
      return stationery.matches.some((key) => entryType.includes(key))
    })
    return itemStock
      ? `${number(itemStock.remaining ?? itemStock.remaining_count ?? itemStock.remaining_quantity)}/${number(itemStock.total_assigned ?? itemStock.total_stock ?? itemStock.total_quantity)}`
      : '--/--'
  }

  const getStat = (...keys) => {
    for (const key of keys) {
      if (stats?.[key] !== undefined && stats?.[key] !== null) return stats[key]
    }
    return 0
  }

  // FIX - ADMIN GLOBAL: Admin ko bina Branch Select kiye bhi GLOBAL data dikhega. Pehle yaha safePendingRows = [] kar diya tha, isliye Admin me sab 0 dikh raha tha. Ab Admin Global me bhi asli data dikhega.
  const isAdminGlobal = isAdmin && !isBranchDashboard
  const safePendingRows = pendingRows
  const safeClearedBills = clearedBills
  const safeAllBills = allBills

  const pendingTotal = safePendingRows.reduce((s, r) => s + biltyAmountOf(r), 0)
  const clearedTotal = safeClearedBills.reduce((s, r) => s + biltyAmountOf(r), 0)
  const allBilties = [...safePendingRows, ...safeClearedBills]
  const todayRows = allBilties.filter((r) => biltyDateKey(r.lr_date || r.created_at || r.cleared_at) === todayKey())
  const todayPendingTotal = todayRows.reduce((s, r) => s + biltyAmountOf(r), 0)
  const thisMonthKey = `${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,'0')}`
  const monthRows = allBilties.filter((r) => biltyDateKey(r.lr_date || r.created_at || r.cleared_at).startsWith(thisMonthKey))
  const monthPendingTotal = monthRows.reduce((s, r) => s + biltyAmountOf(r), 0)
  const displayTodayCount = (todayRows.length > 0 ? todayRows.length : Number(getStat('today_lr', 'todaysBooking')))
  const displayMonthCount = (monthRows.length > 0 ? monthRows.length : Number(getStat('month_lr', 'monthlyBooking')))
  const displayTodayRevenue = (todayRows.length > 0 ? todayPendingTotal : Number(getStat('today_revenue')))
  const displayMonthRevenue = (monthRows.length > 0 ? monthPendingTotal : Number(getStat('month_revenue')))
  const displayPendingAmount = (safePendingRows.length > 0 ? pendingTotal : Number(getStat('pending_amount', 'pendingAmount')))

  const isBillClear = (b) => b?.bill_clear_status === true || String(b?.bill_clear_status).toLowerCase() === 'true'
  const isBillPaymentReceived = (b) => isBillClear(b) || ['received', 'paid', 'cleared', 'bill clear'].includes(String(b?.payment_status || b?.status || '').toLowerCase())
  const billBalance = (b) => isBillPaymentReceived(b) ? 0 : Number(b?.net_balance ?? b?.balance_due ?? b?.grand_total ?? 0)
  const billNoOf = (b) => b?.bill_no || b?.invoice_no || b?.bill_number || b?.billNo || ''
  const billGrandTotal = (b) => Number(b?.grand_total ?? b?.total_amount ?? b?.amount ?? 0)
  const billTotalAmount = safeAllBills.reduce((s, b) => s + billGrandTotal(b), 0)
  const billPendingAmount = safeAllBills.filter((b) => billBalance(b) > 0).reduce((s, b) => s + billBalance(b), 0)
  const billClearedAmount = safeAllBills.filter((b) => billBalance(b) <= 0).reduce((s, b) => s + billGrandTotal(b), 0)
  const billTotalCount = safeAllBills.length
  const displayBillAmount = billTotalAmount

  function findBillForBilty(entry) {
    return safeAllBills.find((bill) => String(bill.bilty_id || '') === String(entry.id || '')) || null
  }
  function getBiltyBillingStatus(entry) {
    const bill = findBillForBilty(entry)
    if (!bill) return { label: 'Billing pending', sub: 'Is Bilty ka Bill abhi nahi bana hai', cls: 'bg-red-100 text-red-700', dot: 'bg-red-500' }
    if (isBillClear(bill)) return { label: `Bill ${billNoOf(bill)} - Bill Clear ✅`, sub: `Is Bilty ka Bill ${billNoOf(bill)} clear ho gaya hai`, cls: 'bg-green-100 text-green-700', dot: 'bg-green-500' }
    if (isBillPaymentReceived(bill)) return { label: `Bill ${billNoOf(bill)} - Payment Received ✅`, sub: `Is Bilty ka Bill ${billNoOf(bill)} tha, Payment Received ho gaya hai`, cls: 'bg-green-100 text-green-700', dot: 'bg-green-500' }
    return { label: `Bill ${billNoOf(bill)} - Payment Pending`, sub: `Is Bilty ka Bill ${billNoOf(bill)} ban gaya hai, Payment baaki hai`, cls: 'bg-yellow-100 text-yellow-800', dot: 'bg-yellow-500' }
  }
  function renderBiltyBillDetails(entry) {
    const bill = findBillForBilty(entry)
    if (!bill) return null
    const received = isBillPaymentReceived(bill)
    const billClear = isBillClear(bill)
    return (
      <section aria-label={`Bill details for ${entry.lr_no}`} className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">Bill Details</h3>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <dt className="text-slate-500">Bill Date</dt><dd className="font-medium text-slate-800">{displayDate(bill.bill_date)}</dd>
          <dt className="text-slate-500">Bill Number</dt><dd className="font-medium text-slate-800">{billNoOf(bill) || '—'}</dd>
          <dt className="text-slate-500">Invoice No.</dt><dd className="font-medium text-slate-800">{entry.invoice_no || bill.invoice_no || '—'}</dd>
          <dt className="text-slate-500">Bilty No.</dt><dd className="font-medium text-slate-800">{entry.lr_no || '—'}</dd>
          <dt className="text-slate-500">PO NO.</dt><dd className="font-medium text-slate-800">{bill.po_no || '—'}</dd>
          <dt className="text-slate-500">Bill Amount</dt><dd className="font-bold text-slate-900">{money(billGrandTotal(bill))}</dd>
          <dt className="text-slate-500">Bill Status</dt>
          <dd className={received ? 'font-bold text-green-700' : 'font-bold text-amber-700'}>
            {billClear ? `✅ Bill Clear${bill.payment_received_date ? ` · ${displayDate(bill.payment_received_date)}` : ''}` : received ? `✅ Payment Received${bill.payment_received_date ? ` · ${displayDate(bill.payment_received_date)}` : ''}` : bill.payment_status || 'Pending'}
          </dd>
        </dl>
        {!billClear && canClearPending && (
          <button
            type="button"
            disabled={String(receivingBillId) === String(bill.id)}
            onClick={() => openBillPaymentDialog(bill, entry)}
            className="mt-3 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            {String(receivingBillId) === String(bill.id) ? 'Saving…' : 'Mark Bill Clear'}
          </button>
        )}
      </section>
    )
  }
  const pendingBillsBox = safeAllBills.filter((b) => billBalance(b) > 0)
  const clearedBillsBox = safeAllBills.filter((b) => billBalance(b) <= 0)
  const billClearByNumber = new Map()
  safeAllBills.filter(isBillClear).forEach((bill) => {
    const billNumber = String(billNoOf(bill)).trim()
    if (billNumber && !billClearByNumber.has(billNumber.toUpperCase())) {
      billClearByNumber.set(billNumber.toUpperCase(), bill)
    }
  })
  const billClearBills = [...billClearByNumber.values()].sort((a, b) => {
    const dateA = Date.parse(a.payment_received_date || '') || 0
    const dateB = Date.parse(b.payment_received_date || '') || 0
    return dateB - dateA
  })
  const visibleBillClearBills = billClearBills.filter((bill) =>
    String(billNoOf(bill)).toLowerCase().includes(billClearSearch.trim().toLowerCase())
  )
  const billClearTotalAmount = billClearBills.reduce((sum, bill) => sum + billGrandTotal(bill), 0)

  function openBillUrl(b) {
    if (!b) return '#'
    return branchPath('bill-list')
  }

  return (
    <main className="min-h-screen bg-slate-50 font-sans text-slate-800">
      <header className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white p-3">
        <div className="flex items-center gap-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-700 text-sm font-extrabold text-white">BTC</div>
          <strong className="text-sm font-bold text-slate-900">{title}</strong>
          <span className="rounded bg-blue-100 px-2 py-1 text-xs font-semibold text-blue-600">
            TMS 6.0 Live{isAdmin && !isBranchDashboard ? ' - Global' : ''}
          </span>
          <span className="text-xs font-semibold text-green-600">● System Online</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={handleTrack} className="flex">
            <label className="sr-only" htmlFor="dashboard-track">Track LR or bilty number</label>
            <input
              id="dashboard-track"
              value={trackNumber}
              onChange={(event) => setTrackNumber(event.target.value)}
              placeholder="Enter LR / Bilty Number..."
              className="w-56 rounded-l-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
            />
            <button type="submit" className="rounded-r-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700">
              <Search className="mr-1 inline h-4 w-4" />Track
            </button>
          </form>
          {isAdmin && !isBranchDashboard && (
            <>
              <label className="sr-only" htmlFor="dashboard-branch">Switch to branch dashboard</label>
              <select
                id="dashboard-branch"
                value=""
                onChange={(event) => {
                  if (event.target.value) navigate(`/branch/${encodeURIComponent(event.target.value)}/dashboard`)
                }}
                className="max-w-48 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Branch</option>
                {branches.map((item) => {
                  // FIX: Branch Select - url_slug khali ho to branch_code / slug se kaam chalega, warna Select dabane pe kuch nahi hota tha
                  const slugValue = item.url_slug || item.branch_code || item.slug || item.branch_slug || ''
                  return (
                    <option key={item.id || slugValue} value={slugValue}>{item.branch_name || item.branch_code}</option>
                  )
                })}
              </select>
            </>
          )}
          {isBranchDashboard && isAdminUser && (
            <button
              type="button"
              onClick={() => navigate('/admin/dashboard')}
              className="rounded-md border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-200"
            >
              Back to Admin
            </button>
          )}
          <div className="relative">
            <button
              type="button"
              aria-label="Notifications"
              aria-expanded={showNotifications}
              onClick={() => { setShowNotifications((open) => !open); setShowProfileMenu(false) }}
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100"
            >
              <Bell className="h-5 w-5" />
              {safePendingRows.length > 0 && (
                <span className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white">{safePendingRows.length > 99 ? '99+' : safePendingRows.length}</span>
              )}
            </button>
            {showNotifications && (
              <div className="absolute right-0 top-full z-20 mt-2 w-64 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-lg">
                <strong className="text-slate-800">Notifications</strong>
                {safePendingRows.length > 0 ? (
                  <div className="mt-2">
                    <p className="font-bold text-red-600">⚠️ {safePendingRows.length} Bilty Pending hai</p>
                    <p className="text-slate-500">Total Pending: {money(pendingTotal)}</p>
                    <p className="mt-1 text-slate-500">Payment aaye to Pending se Clear kar do.</p>
                  </div>
                ) : (
                  <p className="mt-2 text-slate-500">Koi Pending Bilty nahi hai. Sab Clear hai ✅</p>
                )}
              </div>
            )}
          </div>
          <div className="relative flex items-center gap-2 border-l border-slate-200 pl-3">
            <button
              type="button"
              aria-expanded={showProfileMenu}
              onClick={() => { setShowProfileMenu((open) => !open); setShowNotifications(false) }}
              className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-slate-100"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-200 text-xs font-bold text-slate-700">
                {(currentUser?.username || (isAdminUser ? 'Admin' : title)).slice(0, 2).toUpperCase()}
              </span>
              <span className="hidden text-xs font-semibold capitalize text-slate-700 sm:inline">
                {isAdminUser ? 'Admin' : currentUser?.username || title}
              </span>
            </button>
            {showProfileMenu && (
              <div className="absolute right-0 top-full z-20 mt-2 w-48 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                <button
                  type="button"
                  onClick={() => navigate(isAdminUser ? '/admin/users' : branchPath('user-management'))}
                  className="block w-full px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50"
                >
                  Profile
                </button>
                <button
                  type="button"
                  onClick={() => navigate(isAdminUser ? '/admin/settings' : branchPath('settings'))}
                  className="block w-full px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                >
                  Settings
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-700 hover:bg-red-50"
                >
                  <LogOut className="h-4 w-4" />Logout
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {trackError && (
        <div role="alert" className="border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-800">
          {trackError}
        </div>
      )}
      {trackResult && (
        <div role="dialog" aria-modal="true" aria-labelledby="tracking-result-title" className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4">
          <section className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="tracking-result-title" className="text-lg font-bold text-slate-900">Tracking details</h2>
                <p className="mt-1 text-sm text-slate-500">LR / Bilty {trackResult.lr_no}</p>
              </div>
              <button type="button" aria-label="Close tracking details" onClick={() => setTrackResult(null)} className="rounded px-2 py-1 text-slate-500 hover:bg-slate-100">×</button>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <dt className="text-slate-500">Status</dt><dd className="font-semibold text-slate-900">{trackResult.status || 'Unknown'}</dd>
              <dt className="text-slate-500">From</dt><dd className="text-slate-900">{trackResult.from_name || '—'}</dd>
              <dt className="text-slate-500">To</dt><dd className="text-slate-900">{trackResult.to_name || '—'}</dd>
              <dt className="text-slate-500">Consignee</dt><dd className="text-slate-900">{trackResult.consignee_name || '—'}</dd>
              <dt className="text-slate-500">POD Status</dt><dd className="text-slate-900">{trackResult.pod_status || '—'}</dd>
            </dl>
          </section>
        </div>
      )}

      <nav aria-label="Main navigation" className="border-b border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-1 px-3 py-2">
          {menuItems.map((category) => (
            <div key={category.label} className="relative">
              <button
                type="button"
                aria-expanded={activeMenu === category.label}
                onClick={() => setActiveMenu(activeMenu === category.label ? '' : category.label)}
                className={`flex items-center gap-1 rounded-md px-3 py-2 text-xs font-semibold hover:bg-blue-50 hover:text-blue-700 ${activeMenu === category.label ? 'bg-blue-50 text-blue-700' : 'text-slate-700'}`}
              >
                {category.label}<ChevronDown className="h-3 w-3" />
              </button>
              {activeMenu === category.label && (
                <div className="absolute left-0 top-full z-20 mt-1 min-w-48 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                  {category.items.filter((item) => !item.adminOnly || isAdmin).map((item) => item.action === 'refresh' ? (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => { setRefreshKey((key) => key + 1); setActiveMenu('') }}
                      className="block w-full px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                    >
                      {item.label}
                    </button>
                  ) : (
                    <Link
                      key={item.label}
                      to={branchPath(item.path)}
                      onClick={() => setActiveMenu('')}
                      className="block px-3 py-2 text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                    >
                      {item.label}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </nav>

      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        {statsUnavailable && (
          <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Dashboard statistics are temporarily unavailable because the database could not be queried.
          </div>
        )}

        <section aria-labelledby="quick-actions-title">
          <div className="mb-3 flex items-center gap-2">
            <Activity className="h-5 w-5 text-blue-600" />
            <h1 id="quick-actions-title" className="text-lg font-bold text-slate-900">Quick Actions</h1>
          </div>
          <div className="flex flex-wrap gap-3">
            {quickActions.map(({ label, path, icon: Icon, color, adminOnly }) => (
              !adminOnly || isAdmin ? <Link
                key={label}
                to={branchPath(path)}
                className={`flex items-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors ${color}`}
              >
                <Icon className="h-4 w-4" />+ {label}
              </Link> : null
            ))}
          </div>
        </section>

        <section aria-label="Dashboard statistics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Link to={branchPath('bookings/list?filter=today')} className="block rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-blue-300 hover:shadow">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Today&apos;s Booking</p>
            <p className="mt-3 text-2xl font-extrabold text-slate-900">{number(displayTodayCount)} <span className="text-sm font-medium text-slate-500">Bilties</span></p>
            <p className="mt-2 text-sm text-slate-600">Today&apos;s Revenue <strong className="text-slate-900">{money(displayTodayRevenue)}</strong></p>
          </Link>
          <Link to={branchPath('bookings/list?filter=month')} className="block rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-blue-300 hover:shadow">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">This Month&apos;s Booking</p>
            <p className="mt-3 text-2xl font-extrabold text-slate-900">{number(displayMonthCount)} <span className="text-sm font-medium text-slate-500">Bilties</span></p>
            <p className="mt-2 text-sm text-slate-600">Month&apos;s Revenue <strong className="text-slate-900">{money(displayMonthRevenue)}</strong></p>
          </Link>
          <Link to={branchPath('billing/pending')} className="block rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-blue-300 hover:shadow">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Bilty Amount</p>
            <p className="mt-3 text-2xl font-extrabold text-slate-900">{money(displayPendingAmount)}</p>
            <div className="mt-3 grid grid-cols-2 gap-y-2 text-xs text-slate-600">
              <span>Pending Bilties <strong>{number(safePendingRows.length)}</strong></span>
              <span>Cleared Bilties <strong>{number(safeClearedBills.length)}</strong></span>
              <span>Cleared Amount <strong>{money(clearedTotal)}</strong></span>
              <span>Total Bilty <strong>{money(pendingTotal + clearedTotal)}</strong></span>
            </div>
          </Link>
          <Link to={branchPath('bill-list')} className="block rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-blue-300 hover:shadow">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Bill Amount</p>
            <p className="mt-3 text-2xl font-extrabold text-slate-900">{money(displayBillAmount)}</p>
            <div className="mt-3 space-y-2 text-sm text-slate-700">
              <p>Total Bills <strong>{number(billTotalCount)}</strong></p>
              <p>Pending Bill Amount <strong>{money(billPendingAmount)}</strong></p>
              <p>Cleared Bill Amount <strong>{money(billClearedAmount)}</strong></p>
              <p>Pending Bills <strong>{number(pendingBillsBox.length)}</strong></p>
            </div>
          </Link>
        </section>

        {monthlyStatsError ? (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {monthlyStatsError}
          </div>
        ) : (
          <MonthlyStatsCharts bills={monthlyStats.bills} bilties={monthlyStats.bilties} />
        )}

        {isAdmin && <BranchPaymentStatus />}

        <section aria-labelledby="pending-amounts-title" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex gap-2">
            <button type="button" onClick={() => setBillTab('pending')} className={`rounded-full px-4 py-2 text-sm font-bold ${billTab === 'pending' ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Pending Bilty ({safePendingRows.length})</button>
            <button type="button" onClick={() => setBillTab('cleared')} className={`rounded-full px-4 py-2 text-sm font-bold ${billTab === 'cleared' ? 'bg-green-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Cleared Bilty ({safeClearedBills.length})</button>
          </div>
          {billTab === 'cleared' ? (
            <div>
              <h2 className="mb-2 text-base font-bold text-slate-900">Cleared Bilty</h2>
              {clearedError ? (
                <p className="text-sm text-amber-800">{clearedError}</p>
              ) : safeClearedBills.length === 0 ? (
                <p className="text-sm text-slate-500">Abhi koi Bilty Clear nahi hui hai.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {safeClearedBills.map((entry) => (
                    <div key={entry.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">{entry.lr_no || 'Bilty'} <span className="font-normal text-slate-500">· {entry.consignor_name || entry.consignee_name || 'Customer not specified'}</span></p>
                        <p className="text-xs text-slate-500">Cleared on: {entry.cleared_at || 'Today'}{entry.cleared_by ? ` · By: ${entry.cleared_by}` : ''}{entry.branch_code ? ` · ${entry.branch_code}` : ''}</p>
                        {renderBiltyBillDetails(entry)}
                      </div>
                      <div className="flex items-center gap-3">
                        <strong className="text-sm text-green-700">{money(biltyAmountOf(entry))}</strong>
                        <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-bold text-green-700">✓ Cleared</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
          <div>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <h2 id="pending-amounts-title" className="text-base font-bold text-slate-900">Bilty</h2>
            <span className="text-xs text-slate-500">Showing up to 100 unpaid bilties</span>
            {loading && <span className="text-xs text-slate-500">Updating…</span>}
          </div>
          {pendingError ? (
            <p role="alert" className="text-sm text-amber-800">{pendingError}</p>
          ) : safePendingRows.length === 0 ? (
            <p className="text-sm text-slate-500">No pending bilty amounts found.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {safePendingRows.map((entry) => (
                <div key={entry.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{entry.lr_no || 'Bilty'} <span className="font-normal text-slate-500">· {entry.consignor_name || entry.consignee_name || 'Customer not specified'}</span></p>
                    {(() => { const st = getBiltyBillingStatus(entry); return (<><span className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${st.cls}`}><span className={`h-2 w-2 rounded-full ${st.dot}`} />{st.label}</span><p className="mt-1 text-[11px] text-slate-500">{st.sub}</p></>) })()}
                    <p className="text-xs text-slate-500">{entry.lr_date || 'Date unavailable'}{entry.branch_code ? ` · ${entry.branch_code}` : ''}</p>
                    {renderBiltyBillDetails(entry)}
                  </div>
                  <div className="flex items-center gap-3">
                    <strong className="text-sm text-red-700">{money(biltyAmountOf(entry))}</strong>
                    {canClearPending && (
                      <button
                        type="button"
                        onClick={() => setPendingToClear(entry)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />Clear
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>
          )}
        </section>

        <section aria-label="Bill Box" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex gap-2">
            <button type="button" onClick={() => setBillBoxTab('pending')} className={`rounded-full px-4 py-2 text-sm font-bold ${billBoxTab === 'pending' ? 'bg-yellow-500 text-white' : 'bg-slate-100 text-slate-700'}`}>Pending Bills ({pendingBillsBox.length})</button>
            <button type="button" onClick={() => setBillBoxTab('cleared')} className={`rounded-full px-4 py-2 text-sm font-bold ${billBoxTab === 'cleared' ? 'bg-green-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Cleared Bills ({clearedBillsBox.length})</button>
            <button type="button" onClick={() => setBillBoxTab('bill-clear')} className={`rounded-full px-4 py-2 text-sm font-bold ${billBoxTab === 'bill-clear' ? 'bg-emerald-700 text-white' : 'bg-slate-100 text-slate-700'}`}>Bill Clear ({billClearBills.length})</button>
          </div>
          <h2 className="mb-2 text-base font-bold text-slate-900">Bill</h2>
          {billBoxTab === 'bill-clear' ? (
            <div>
              <p className="mb-4 text-sm font-bold text-slate-800">
                Total Bill Clear: {billClearBills.length} Bills | Total Amount: {money(billClearTotalAmount)}
              </p>
              <label className="mb-3 flex max-w-sm items-center gap-2 rounded-md border border-slate-300 px-3 py-2">
                <Search className="h-4 w-4 text-slate-500" />
                <span className="sr-only">Search by Bill Number</span>
                <input
                  type="search"
                  value={billClearSearch}
                  onChange={(event) => setBillClearSearch(event.target.value)}
                  placeholder="Search by Bill Number"
                  className="w-full text-sm outline-none"
                />
              </label>
              {visibleBillClearBills.length === 0 ? (
                <p className="py-4 text-sm text-slate-500">{billClearBills.length ? 'No Bill Clear entries match this Bill Number.' : 'No bills cleared yet.'}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Bill Number</th>
                        <th className="px-3 py-2">Payment Received Date</th>
                        <th className="px-3 py-2 text-right">Bill Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleBillClearBills.map((bill) => (
                        <tr key={String(billNoOf(bill)).toUpperCase()}>
                          <td className="px-3 py-3 font-semibold text-slate-900">{billNoOf(bill)}</td>
                          <td className="px-3 py-3">{displayDate(bill.payment_received_date)}</td>
                          <td className="px-3 py-3 text-right font-bold">{money(billGrandTotal(bill))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (billBoxTab === 'pending' ? pendingBillsBox : clearedBillsBox).length === 0 ? (
            <p className="text-sm text-slate-500">{billBoxTab === 'pending' ? 'No pending bills.' : 'No cleared bills.'}</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {(billBoxTab === 'pending' ? pendingBillsBox : clearedBillsBox).map((b) => (
                <div key={b.id || b.bill_no || b.invoice_no} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <button type="button" onClick={() => setViewBill(b)} className="text-left font-semibold text-blue-700 underline hover:text-blue-900">
                      {b.bill_no || b.invoice_no || b.bill_number}
                    </button>
                    <span className="font-normal text-slate-500"> · Bilty No: {b.lr_no || (Array.isArray(b.items) ? b.items.map((i) => i.lr_no).join(', ') : '') || '—'} · {b.party_name || b.customer_name || b.consignor_name || ''}</span>
                    <br />
                    <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${billBoxTab === 'cleared' ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-800'}`}>{billBoxTab === 'cleared' ? 'Payment Received ✅' : 'Bill Done - Payment Pending'}</span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <strong className="text-sm text-slate-900">{money(b.grand_total || b.total_amount || b.amount)}</strong>
                    <button type="button" onClick={() => setViewBill(b)} className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100">
                      👁 View Bill
                    </button>
                    <button type="button" onClick={() => navigate(openBillUrl(b))} className="inline-flex items-center gap-1 rounded-md border border-purple-200 px-2.5 py-1.5 text-xs font-semibold text-purple-800 hover:bg-purple-50">
                      ↗ Bill List me kholo
                    </button>
                    {billBoxTab === 'pending' && canClearPending && (
                      <button type="button" onClick={() => setBillToClear(b)} className="inline-flex items-center gap-1 rounded-md border border-emerald-200 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50">
                        <CheckCircle2 className="h-4 w-4" />Clear
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center gap-2">
            <ArrowDownToLine className="h-5 w-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">Stationery &amp; Printed Books Stock (Remaining)</h2>
            {loading && <span className="text-xs text-slate-500">Updating…</span>}
            <Link
              to={isBranchDashboard ? branchPath('stationery-stock') : '/admin/stationery-stock'}
              className="ml-auto text-sm font-semibold text-blue-700 hover:underline"
            >
              {isBranchDashboard ? 'View & request stock' : 'Manage stock'}
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {stationeryTypes.map((item) => (
              <div key={item.label} className="flex items-center justify-between rounded-lg bg-slate-50 px-4 py-3">
                <span className="text-xs font-bold tracking-wide text-slate-600">{item.label}</span>
                <span className="text-sm font-bold text-slate-900">{stockBalance(item)}</span>
              </div>
            ))}
          </div>
        </section>
        {isBranchDashboard && (
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">Bilty / Bill Series Status</h2>
              <Link to={branchPath('stationery-stock')} className="text-sm font-semibold text-blue-700 hover:underline">Manage series</Link>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-[900px] w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr>
                    {['Branch Name', 'Series Type', 'Series Start', 'Series End', 'Last Used', 'Next Number', 'Remaining', 'Status'].map(label => <th key={label} className="px-3 py-3">{label}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {documentSeriesStatus.map(row => (
                    <tr key={`${row.branch_id}-${row.series_type}`}>
                      <td className="px-3 py-3 font-semibold">{row.branch_name} ({row.branch_code})</td>
                      <td className="px-3 py-3">{row.series_type === 'bilty' ? 'Bilty' : 'Bill'}</td>
                      <td className="px-3 py-3">{row.series_start || '—'}</td>
                      <td className="px-3 py-3">{row.series_end || '—'}</td>
                      <td className="px-3 py-3">{row.last_used || '—'}</td>
                      <td className="px-3 py-3 font-semibold">{row.next_number || '—'}</td>
                      <td className="px-3 py-3">{row.remaining ?? '—'}</td>
                      <td className="px-3 py-3">
                        <span className={`rounded-full px-2 py-1 text-xs font-bold ${
                          row.status === 'Khatam' ? 'bg-red-100 text-red-700'
                            : row.status === 'Khatam Hone Wala' ? 'bg-amber-100 text-amber-800'
                              : row.status === 'Active' ? 'bg-green-100 text-green-700'
                                : 'bg-slate-100 text-slate-600'
                        }`}>{row.status}</span>
                      </td>
                    </tr>
                  ))}
                  {!documentSeriesStatus.length && <tr><td colSpan={8} className="px-3 py-5 text-center text-slate-500">Series status is currently unavailable.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
      {pendingToClear && (
        <div role="dialog" aria-modal="true" aria-labelledby="clear-pending-title" className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4">
          <section className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="clear-pending-title" className="text-lg font-bold text-slate-900">Clear pending amount?</h2>
                <p className="mt-2 text-sm text-slate-600">
                  Are you sure you want to clear the pending amount for {pendingToClear.lr_no} ({money(biltyAmountOf(pendingToClear))})?
                  This marks the bilty as cleared; it does not create a payment receipt.
                </p>
              </div>
              <button type="button" aria-label="Close confirmation" disabled={clearingPending} onClick={() => setPendingToClear(null)} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={clearingPending} onClick={() => setPendingToClear(null)} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Cancel
              </button>
              <button type="button" disabled={clearingPending} onClick={clearPendingAmount} className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                {clearingPending ? 'Clearing…' : 'Confirm clear'}
              </button>
            </div>
          </section>
        </div>
      )}
      {billToClear && (
        <div role="dialog" aria-modal="true" aria-labelledby="clear-bill-title" className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4">
          <section className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="clear-bill-title" className="text-lg font-bold text-slate-900">Clear bill?</h2>
                <p className="mt-2 text-sm text-slate-600">
                  Are you sure you want to clear Bill {billToClear.bill_no} ({money(billToClear.grand_total)})?
                  Sirf Bill Cleared me jayega, Bilty ko kuch nahi hoga.
                </p>
              </div>
              <button type="button" aria-label="Close confirmation" disabled={clearingBill} onClick={() => setBillToClear(null)} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={clearingBill} onClick={() => setBillToClear(null)} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Cancel
              </button>
              <button type="button" disabled={clearingBill} onClick={clearBillAmount} className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                {clearingBill ? 'Clearing…' : 'Confirm clear'}
              </button>
            </div>
          </section>
        </div>
      )}
      {billToReceive && (
        <div role="dialog" aria-modal="true" aria-labelledby="receive-bill-title" className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4">
          <section className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <h2 id="receive-bill-title" className="text-lg font-bold text-slate-900">Confirm Bill Clear</h2>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <dt className="text-slate-500">Bill Number</dt>
              <dd><input aria-label="Bill Number" readOnly value={billNoOf(billToReceive)} className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1 font-semibold" /></dd>
              <dt className="text-slate-500">Bilty No.</dt>
              <dd><input aria-label="Bilty No." readOnly value={billToReceive.clearBiltyNo || '—'} className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1" /></dd>
              <dt className="text-slate-500">Party Name</dt>
              <dd><input aria-label="Party Name" readOnly value={billToReceive.clearPartyName || '—'} className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1" /></dd>
              <dt className="text-slate-500">Bill Amount</dt>
              <dd><input aria-label="Bill Amount" readOnly value={money(billGrandTotal(billToReceive))} className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1 font-bold" /></dd>
              <dt className="text-slate-500">Payment Received Date</dt>
              <dd><input aria-label="Payment Received Date" required type="date" value={paymentReceivedDate} onChange={(event) => setPaymentReceivedDate(event.target.value)} className="w-full rounded border border-slate-300 px-2 py-1" /></dd>
              <dt className="text-slate-500">Payment Mode (Optional)</dt>
              <dd>
                <select aria-label="Payment Mode (Optional)" value={paymentMode} onChange={(event) => setPaymentMode(event.target.value)} className="w-full rounded border border-slate-300 px-2 py-1">
                  <option value="">Not specified</option>
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank</option>
                  <option value="UPI">UPI</option>
                  <option value="Cheque">Cheque</option>
                </select>
              </dd>
            </dl>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={String(receivingBillId) === String(billToReceive.id)} onClick={() => setBillToReceive(null)} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Cancel
              </button>
              <button type="button" disabled={!paymentReceivedDate || String(receivingBillId) === String(billToReceive.id)} onClick={confirmBillPaymentReceived} className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                {String(receivingBillId) === String(billToReceive.id) ? 'Saving…' : 'Confirm - Bill Clear'}
              </button>
            </div>
          </section>
        </div>
      )}
      {viewBill && (
        <div role="dialog" aria-modal="true" aria-labelledby="view-bill-title" className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4">
          <section className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="view-bill-title" className="text-lg font-bold text-slate-900">Bill Details</h2>
                <p className="mt-1 text-sm text-slate-500">Is Bill ka pura detail yahi dikh jayega</p>
              </div>
              <button type="button" onClick={() => setViewBill(null)} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <dt className="text-slate-500">Bill No</dt><dd className="font-bold text-slate-900">{viewBill.bill_no || viewBill.invoice_no || viewBill.bill_number || '—'}</dd>
              <dt className="text-slate-500">Party</dt><dd className="font-bold text-slate-900">{viewBill.party_name || viewBill.customer_name || viewBill.consignor_name || viewBill.consignee_name || '—'}</dd>
              <dt className="text-slate-500">Bilty No / LR No</dt><dd className="font-bold text-slate-900">{viewBill.lr_no || viewBill.bilty_no || (Array.isArray(viewBill.items) ? viewBill.items.map((i) => i.lr_no).filter(Boolean).join(', ') : '') || '— (Abhi Link nahi hua)'}</dd>
              <dt className="text-slate-500">Bill Date</dt><dd className="text-slate-900">{viewBill.bill_date || viewBill.date || viewBill.created_at || '—'}</dd>
              <dt className="text-slate-500">Amount</dt><dd className="font-bold text-slate-900">{money(viewBill.grand_total || viewBill.total_amount || viewBill.amount)}</dd>
              <dt className="text-slate-500">Balance / Pending</dt><dd className="font-bold text-red-700">{money(billBalance(viewBill))}</dd>
              <dt className="text-slate-500">Status</dt><dd className="font-bold text-slate-900">{isBillClear(viewBill) ? 'Bill Clear ✅' : billBalance(viewBill) <= 0 ? 'Payment Clear ✅' : 'Payment Pending'}</dd>
              <dt className="text-slate-500">Branch</dt><dd className="text-slate-900">{viewBill.branch_code || viewBill.branch_name || branchSlug || '—'}</dd>
            </dl>
            {Array.isArray(viewBill.items) && viewBill.items.length > 0 && (
              <div className="mt-4 border-t border-slate-200 pt-3">
                <p className="text-sm font-bold text-slate-900">Bill Items ({viewBill.items.length})</p>
                <ul className="mt-2 space-y-1 text-sm text-slate-700">
                  {viewBill.items.map((it, idx) => (
                    <li key={idx} className="flex justify-between gap-2"><span>{it.description || it.item_name || it.lr_no || `Item ${idx + 1}`}</span><span className="font-semibold">{money(it.amount || it.total || it.grand_total)}</span></li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setViewBill(null)} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                Band karo
              </button>
              <button type="button" onClick={() => { setViewBill(null); navigate(openBillUrl(viewBill)) }} className="rounded-md bg-purple-700 px-3 py-2 text-sm font-semibold text-white hover:bg-purple-800">
                ↗ Bill List me kholo
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  )
}
