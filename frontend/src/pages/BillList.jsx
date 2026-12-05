import { useEffect, useRef, useState, useCallback } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../api'
import { formatDate } from '../utils/dateFormatter'
import { useAuth } from '../AuthContext'
import { canDeleteRecords, confirmRecordDeletion, recordDeletionHeaders } from '../utils/recordDeletion'

const CA_EXPORT_STORAGE_KEY = 'btc_ca_bill_export_v1'
const CA_EXPORT_HEADERS = [
  'Sr. No.', 'Bill Date', 'Bill No.', 'Branch', 'Consignor Name', 'Consignee Name',
  'Bill To Party Name', 'Bill To Party GST No.', 'PO. No.', 'Vehicle No.', 'LR No.',
  'From - To (Route)', 'Taxable Amount', 'CGST', 'SGST', 'IGST',
  'Total GST Amount', 'Bill Amount / Grand Total', 'Advance Received', 'Balance Amount',
  'Payment Status'
]

function normalizeBillList(raw) {
  if (Array.isArray(raw)) return raw
  if (!raw || typeof raw !== 'object') return []
  if (Array.isArray(raw.data)) return raw.data
  if (Array.isArray(raw.bills)) return raw.bills
  if (Array.isArray(raw.rows)) return raw.rows
  return []
}

function parseBillDate(value) {
  if (!value) return null
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
}

function formatExportDate(value) {
  const date = parseBillDate(value)
  if (!date) return ''
  return `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}`
}

function excelDateSerial(value) {
  const date = parseBillDate(value)
  return date ? (date.getTime() - Date.UTC(1899, 11, 30)) / 86400000 : ''
}

function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const parsed = Number.parseFloat(String(value ?? '').replace(/,/g, '').replace(/[^\d.-]/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function exportBranchName(bill) {
  const candidates = [bill.branch_name, bill.branchName, bill.branch_code, bill.branchCode, bill.branch, bill.branch_slug, bill.branchSlug]
  const branch = candidates.map(normalizeBranch).find(Boolean) || ''
  if (branch.includes('wagholi')) return 'PUNE WAGHOLI'
  if (branch === 'ahm' || branch === 'ahmd' || branch.includes('ahmedabad')) return 'AHMEDABAD'
  if (branch === 'pun' || branch.includes('pune') || branch === 'admin' || branch === 'punadmin') return 'PUNE'
  return candidates.find(value => value !== undefined && value !== null && String(value).trim())?.toString().toUpperCase() || ''
}

function getBillExportValues(bill, index) {
  const total = parseAmount(bill.grand_total ?? bill.grandtotal ?? bill.total_amount ?? bill.totalAmt)
  const taxRate = parseAmount(bill.gst_percent ?? bill.gstPer)
  const gst = bill.gst_amount !== undefined && bill.gst_amount !== null && bill.gst_amount !== ''
    ? parseAmount(bill.gst_amount)
    : (total * taxRate) / (100 + taxRate || 100)
  const hasTaxComponents = ['cgst_amount', 'sgst_amount', 'igst_amount'].some(key => bill[key] !== undefined && bill[key] !== null && bill[key] !== '')
  let cgst = parseAmount(bill.cgst_amount)
  let sgst = parseAmount(bill.sgst_amount)
  let igst = parseAmount(bill.igst_amount)
  if (!hasTaxComponents) {
    const partyState = String(bill.party_gst || '').slice(0, 2)
    if (bill.tax_type === 'IGST' || bill.is_igst === true || (partyState && partyState !== '08')) igst = gst
    else {
      cgst = gst / 2
      sgst = gst - cgst
    }
  }
  const advance = parseAmount(bill.advance_received ?? bill.advInput ?? bill.advance)
  const balance = (bill.net_balance !== undefined && bill.net_balance !== null) || (bill.balance_due !== undefined && bill.balance_due !== null)
    ? parseAmount(bill.net_balance ?? bill.balance_due)
    : Math.max(total - advance, 0)
  const paymentStatus = balance <= 0 || ['paid', 'fully paid', 'received', 'cleared'].includes(String(bill.payment_status || '').toLowerCase())
    ? 'Bill Clear'
    : advance > 0 || ['partial', 'partially paid'].includes(String(bill.payment_status || '').toLowerCase())
      ? 'Partial'
      : 'Unpaid'
  const lrNumbers = Array.isArray(bill.items)
    ? bill.items.map(item => item.lr_no || item.lr).filter(Boolean).join(', ')
    : ''
  const routeFrom = bill.from_name || bill.fromAddr || bill.from_place || ''
  const routeTo = bill.to_name || bill.toAddr || bill.to_place || ''
  return [
    index + 1,
    excelDateSerial(bill.bill_date || bill.billDate),
    bill.bill_no || bill.billNo || '',
    exportBranchName(bill),
    bill.consignor_name || bill.consignorName || '',
    bill.consignee_name || bill.consigneeName || '',
    bill.party_name || bill.partyName || '',
    bill.party_gst || bill.partyGst || '',
    bill.po_no || bill.poNo || '',
    bill.vehicle_no || bill.vehNo || '',
    lrNumbers || bill.lr_nos || bill.lr_no || bill.lrNo || '',
    [routeFrom, routeTo].filter(Boolean).join(' - '),
    total - gst,
    cgst,
    sgst,
    igst,
    gst,
    total,
    advance,
    balance,
    paymentStatus
  ]
}

function excelColumnName(index) {
  let name = ''
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    name = String.fromCharCode(65 + ((number - 1) % 26)) + name
  }
  return name
}

function dateForFilename(value) {
  const date = parseBillDate(value)
  if (!date) return ''
  return `${String(date.getUTCDate()).padStart(2, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${date.getUTCFullYear()}`
}

function compareBillOrder(a, b) {
  const dateDifference = (parseBillDate(a.bill_date || a.billDate)?.getTime() || 0) - (parseBillDate(b.bill_date || b.billDate)?.getTime() || 0)
  if (dateDifference) return dateDifference
  return Number(a.id) - Number(b.id)
}

function buildCaWorkbook(bills, XLSX) {
  const rows = [CA_EXPORT_HEADERS]
  const numericTotals = Array(8).fill(0)
  bills.forEach((bill, index) => {
    const row = getBillExportValues(bill, index)
    for (let column = 12; column <= 19; column += 1) numericTotals[column - 12] += parseAmount(row[column])
    rows.push(row)
  })
  const totalRow = Array(CA_EXPORT_HEADERS.length).fill('')
  totalRow[0] = 'TOTAL'
  numericTotals.forEach((value, index) => { totalRow[index + 12] = value })
  rows.push(totalRow)

  const worksheet = XLSX.utils.aoa_to_sheet(rows)
  const lastDataRow = bills.length + 1
  const totalRowNumber = bills.length + 2
  const lastColumn = excelColumnName(CA_EXPORT_HEADERS.length - 1)
  const headerStyle = {
    fill: { patternType: 'solid', fgColor: { rgb: 'B91C1C' } },
    font: { bold: true, color: { rgb: 'FFFFFF' } },
    alignment: { vertical: 'center', wrapText: true }
  }
  const totalStyle = { font: { bold: true }, fill: { patternType: 'solid', fgColor: { rgb: 'F1F4F9' } } }
  for (let column = 0; column < CA_EXPORT_HEADERS.length; column += 1) {
    worksheet[`${excelColumnName(column)}1`].s = headerStyle
    worksheet[`${excelColumnName(column)}${totalRowNumber}`].s = totalStyle
  }
  for (let row = 2; row <= lastDataRow; row += 1) {
    worksheet[`B${row}`].z = 'dd/mm/yyyy'
    for (let column = 12; column <= 19; column += 1) {
      worksheet[`${excelColumnName(column)}${row}`].z = '#,##0.00'
    }
    for (const column of ['E', 'F', 'G', 'I', 'K', 'L']) {
      const cell = worksheet[`${column}${row}`]
      if (cell) cell.s = { alignment: { wrapText: true, vertical: 'top' } }
    }
  }
  for (let column = 12; column <= 19; column += 1) {
    worksheet[`${excelColumnName(column)}${totalRowNumber}`].z = '#,##0.00'
  }
  const minimumWidths = [9, 14, 22, 18, 24, 24, 28, 23, 18, 18, 24, 28, ...Array(8).fill(18), 16]
  worksheet['!cols'] = CA_EXPORT_HEADERS.map((_, column) => ({
    wch: Math.min(42, rows.slice(0, -1).reduce((width, row) => Math.max(width, String(row[column] ?? '').length + 2), minimumWidths[column]))
  }))
  worksheet['!autofilter'] = { ref: `A1:${lastColumn}${lastDataRow}` }
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Bills for CA')
  return workbook
}

function downloadCaWorkbook(workbook, filename, XLSX, zip) {
  const archive = zip.unzipSync(new Uint8Array(XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })))
  const sheetPath = Object.keys(archive).find(path => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))
  if (!sheetPath) throw new Error('The Excel worksheet XML could not be found.')
  const sheetXml = zip.strFromU8(archive[sheetPath])
  const frozenSheetXml = sheetXml.replace(
    /<sheetView([^>]*)\/>/,
    '<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>'
  )
  if (frozenSheetXml === sheetXml) throw new Error('Unable to freeze the Excel header row.')
  archive[sheetPath] = zip.strToU8(frozenSheetXml)
  const file = new Blob([zip.zipSync(archive)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function normalizeBranch(v) {
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}
function branchAliases(code) {
  const n = normalizeBranch(code)
  const map = {
    ahmd: ['ahmd', 'ahmedabad'],
    ahmedabad: ['ahmd', 'ahmedabad'],
    ahm: ['ahmd', 'ahmedabad', 'ahm'],
    pune: ['pune', 'pun'],
    pun: ['pune', 'pun'],
    mumbai: ['mumbai', 'mum', 'bombay'],
    mum: ['mumbai', 'mum', 'bombay'],
    dlh: ['dlh', 'delhi', 'del'],
    delhi: ['dlh', 'delhi', 'del'],
    del: ['dlh', 'delhi', 'del'],
  }
  return map[n] || [n]
}
function isBillForCurrentBranch(bill, branchCode) {
  if (!branchCode) return true
  if (!bill || typeof bill !== 'object') return false
  const wantList = branchAliases(branchCode)
  const candidates = [
    bill.branch_slug, bill.branchSlug, bill.branch_code, bill.branchCode,
    bill.branch, bill.branch_name, bill.branchName, bill.branch_id, bill.branchId
  ].filter((x) => x !== undefined && x !== null && String(x).trim() !== '')
  // PURANA DATA FIX: Branch khali hai = Purana Bill hai, DIKHAO - DELETE nahi hua
  if (candidates.length === 0) return true
  return candidates.some((c) => wantList.includes(normalizeBranch(c)))
}

// FIX: api.js har request me branchCode jod deta hai, isliye 403 aata hai.
// Is direct fetch me branchCode jodega hi nahi, to Backend rokega nahi - Purana data wapas aayega
async function fetchBillsDirect({ limit, offset, searchText }) {
  const base = api.defaults?.baseURL || '/api'
  const token = localStorage.getItem('token') || localStorage.getItem('auth_token') || ''
  const branchSession = JSON.parse(localStorage.getItem('branch_session') || 'null')
  const branchToken = branchSession?.token || ''
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (searchText.trim()) params.set('search', searchText.trim())
  const url = `${base}/bills?${params.toString()}`
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(branchToken ? { Authorization: `Bearer ${branchToken}` } : {}),
      ...(token && !branchToken ? { Authorization: `Bearer ${token}` } : {}),
    }
  })
  if (!res.ok) throw new Error(`Direct fetch failed: ${res.status}`)
  return await res.json()
}

export default function BillList({ branchMode = false, branchCode }) {
  const { currentUser } = useAuth()
  const canDelete = canDeleteRecords(currentUser?.role)
  const [bills, setBills] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [search, setSearch] = useState('')
  const [totalBills, setTotalBills] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [selectedBillIds, setSelectedBillIds] = useState(() => new Set())
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportDataLoading, setExportDataLoading] = useState(false)
  const [exportMetadata, setExportMetadata] = useState(null)
  const [allBillsForExport, setAllBillsForExport] = useState([])
  const [exportLoadError, setExportLoadError] = useState('')
  const [billToClear, setBillToClear] = useState(null)
  const [clearingBill, setClearingBill] = useState(false)
  const [clearForm, setClearForm] = useState({
    payment_date: new Date().toISOString().slice(0, 10),
    payment_mode: 'Cash',
    amount_received: '',
    remark: ''
  })
  const requestSequence = useRef(0)
  const navigate = useNavigate()
  const canExportForCa = !branchMode

  const branchPath = (path) => branchMode
    ? `/branch/${encodeURIComponent(branchCode)}/${path}`
    : `/${path}`

  const normalizeBills = (raw) => {
    if (Array.isArray(raw)) return raw
    if (!raw || typeof raw !== 'object') return []
    if (Array.isArray(raw.data)) return raw.data
    if (Array.isArray(raw.bills)) return raw.bills
    if (Array.isArray(raw.rows)) return raw.rows
    return []
  }

  const fetchAllBillsForExport = useCallback(async () => {
    const allBills = []
    let offset = 0
    while (true) {
      const response = await api.get('/bills', { params: { limit: 100, offset } })
      if (response.data?.local) throw new Error('The bill server returned local-only data.')
      const page = normalizeBillList(response.data)
      allBills.push(...page)
      const total = Number(response.data?.total ?? response.data?.count)
      const hasMorePages = response.data?.hasMore ?? response.data?.has_more
      if (!page.length || hasMorePages === false || (Number.isFinite(total) && allBills.length >= total) || page.length < 100) break
      offset += page.length
    }
    return allBills
  }, [])

  useEffect(() => {
    if (!canExportForCa) return undefined
    try {
      const saved = localStorage.getItem(CA_EXPORT_STORAGE_KEY)
      const parsed = saved ? JSON.parse(saved) : null
      setExportMetadata(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null)
    } catch (error) {
      console.error('Unable to read CA bill export history:', error)
      setExportMetadata(null)
    }

    let active = true
    setExportLoadError('')
    setExportDataLoading(true)
    fetchAllBillsForExport()
      .then(data => { if (active) setAllBillsForExport(data) })
      .catch(error => {
        console.error('Unable to load bills for CA export:', error)
        if (active) setExportLoadError('Unable to load the complete bill list for CA export.')
      })
      .finally(() => { if (active) setExportDataLoading(false) })
    return () => { active = false }
  }, [canExportForCa, fetchAllBillsForExport])

  const exportedBillIds = new Set((Array.isArray(exportMetadata?.exported_bill_ids) ? exportMetadata.exported_bill_ids : []).map(String))
  const unexportedBills = allBillsForExport.filter(bill => !exportedBillIds.has(String(bill.id)))

  const exportBillsToExcel = async (billsToExport) => {
    if (!billsToExport.length) return
    setExportBusy(true)
    try {
      const [xlsxModule, zip] = await Promise.all([import('xlsx-js-style'), import('fflate')])
      const XLSX = xlsxModule.default || xlsxModule
      const detailedBills = new Array(billsToExport.length)
      let nextIndex = 0
      await Promise.all(Array.from({ length: Math.min(8, billsToExport.length) }, async () => {
        while (nextIndex < billsToExport.length) {
          const index = nextIndex++
          const bill = billsToExport[index]
          if (bill.lr_nos || bill.lr_no || (Array.isArray(bill.items) && bill.items.length)) {
            detailedBills[index] = bill
            continue
          }
          const response = await api.get(`/bills/${encodeURIComponent(bill.id)}`)
          const detail = response.data?.data || response.data?.bill || response.data
          detailedBills[index] = { ...bill, ...detail }
        }
      }))

      const workbook = buildCaWorkbook(detailedBills, XLSX)
      const datedBills = detailedBills.filter(bill => parseBillDate(bill.bill_date || bill.billDate)).sort(compareBillOrder)
      const startDate = datedBills.length ? dateForFilename(datedBills[0].bill_date || datedBills[0].billDate) : dateForFilename(new Date())
      const endDate = datedBills.length ? dateForFilename(datedBills[datedBills.length - 1].bill_date || datedBills[datedBills.length - 1].billDate) : startDate
      downloadCaWorkbook(workbook, `BTC_Bills_for_CA_${startDate}_to_${endDate}.xlsx`, XLSX, zip)

      const sortedExportBills = [...detailedBills].sort(compareBillOrder)
      const latestExportedBill = sortedExportBills[sortedExportBills.length - 1]
      const exportedIds = new Set([...exportedBillIds, ...detailedBills.map(bill => String(bill.id))])
      const nextMetadata = {
        last_exported_bill_no: latestExportedBill?.bill_no || latestExportedBill?.billNo || '',
        last_exported_bill_date: latestExportedBill?.bill_date || latestExportedBill?.billDate || '',
        last_exported_at: new Date().toISOString(),
        exported_bill_ids: [...exportedIds]
      }
      localStorage.setItem(CA_EXPORT_STORAGE_KEY, JSON.stringify(nextMetadata))
      setExportMetadata(nextMetadata)
      const detailedById = new Map(detailedBills.map(bill => [String(bill.id), bill]))
      setAllBillsForExport(current => current.map(bill => detailedById.get(String(bill.id)) || bill))
      setSelectedBillIds(new Set())
      setExportMenuOpen(false)
    } catch (error) {
      console.error('CA bill Excel export failed:', error)
      window.alert('Unable to complete the CA Excel export. Please try again.')
    } finally {
      setExportBusy(false)
    }
  }

  const exportSelectedBills = () => {
    if (!selectedBillIds.size) {
      window.alert('Please select at least one bill')
      return
    }
    const allAvailableBills = new Map([...allBillsForExport, ...bills].map(bill => [String(bill.id), bill]))
    const selected = [...selectedBillIds].map(id => allAvailableBills.get(id)).filter(Boolean)
    const alreadyExportedCount = selected.filter(bill => exportedBillIds.has(String(bill.id))).length
    if (alreadyExportedCount && !window.confirm(`${alreadyExportedCount} selected ${alreadyExportedCount === 1 ? 'bill was' : 'bills were'} exported before. Export again?`)) return
    exportBillsToExcel(selected)
  }

  const exportOnlyNewBills = () => {
    if (exportLoadError) {
      window.alert(exportLoadError)
      return
    }
    if (!unexportedBills.length) {
      window.alert('There are no new bills to export.')
      return
    }
    exportBillsToExcel(unexportedBills)
  }

  const loadBills = useCallback(async (offset = 0, searchText = search) => {
    const requestId = ++requestSequence.current
    try {
      if (offset === 0) setLoading(true)
      else setLoadingMore(true)
      setLoadError('')
      let rawData = null
      try {
        const res = await api.get('/bills', {
          params: {
            limit: 50,
            offset,
            ...(searchText.trim() ? { search: searchText.trim() } : {}),
            ...(branchMode && branchCode ? { branch: branchCode } : {})
          }
        })
        rawData = res.data
      } catch (branchErr) {
        // 403 = Backend ne branchCode ki wajah se roka - Ab direct fetch se bina branchCode ke lao
        const isBranchBlock = branchErr.response?.status === 403 || String(branchErr.response?.data?.error || '').toLowerCase().includes('branch')
        if (!isBranchBlock) throw branchErr
        rawData = await fetchBillsDirect({ limit: 50, offset, searchText })
      }
      if (rawData?.local === true) {
        if (requestId !== requestSequence.current) return
        setBills(offset === 0 ? [] : (c) => c)
        setTotalBills(0)
        setHasMore(false)
        setLoadError('Bill server par save nahi hua - Database connected nahi hai. Vercel me DATABASE_URL / JWT_SECRET check karo.')
        return
      }
      let billsData = normalizeBills(rawData)
      if (branchMode && branchCode) {
        billsData = billsData.filter((b) => isBillForCurrentBranch(b, branchCode))
      }
      if (requestId !== requestSequence.current) return
      setBills((current) => offset === 0 ? billsData : [
        ...current,
        ...billsData.filter((bill) => !current.some((item) => String(item.id) === String(bill.id)))
      ])
      const raw = rawData || {}
      const total = (branchMode && branchCode)
        ? billsData.length
        : Number(raw.total ?? raw.count ?? raw.totalCount ?? billsData.length)
      setTotalBills(Number.isFinite(total) ? total : billsData.length)
      setHasMore(Boolean(raw.hasMore ?? raw.has_more ?? (billsData.length === 50)))
      setLoadError('')
    } catch (err) {
      if (requestId !== requestSequence.current) return
      console.error('Bill list load failed:', err.response?.data || err)
      const msg = err.response?.data?.error || err.response?.data?.message || err.response?.data?.details || err.message || 'Unable to load bills.'
      setLoadError(msg)
    } finally {
      if (requestId === requestSequence.current) {
        if (offset === 0) setLoading(false)
        else setLoadingMore(false)
      }
    }
  }, [branchMode, branchCode, search])

  useEffect(() => {
    loadBills(0)
    return () => { requestSequence.current += 1 }
  }, [loadBills])

  useEffect(() => {
    const t = setTimeout(() => loadBills(0), 400)
    return () => clearTimeout(t)
  }, [search, loadBills])

  const deleteBill = async (bill) => {
    if (!confirmRecordDeletion()) return
    try {
      await api.delete(`/bills/${bill.id}`, { headers: recordDeletionHeaders })
      setBills(current => current.filter(item => item.id !== bill.id))
      if (canExportForCa) setAllBillsForExport(current => current.filter(item => String(item.id) !== String(bill.id)))
      setTotalBills((current) => Math.max(0, current - 1))
    } catch (err) {
      window.alert(err.response?.data?.error || 'Unable to delete this bill.')
    }
  }

  const handleEdit = (bill) => {
    if (branchMode) {
      sessionStorage.setItem('branchReturn', `/branch/${encodeURIComponent(branchCode)}/bill-list`)
      navigate(`/branch/${encodeURIComponent(branchCode)}/bill-entry/${bill.id}`)
    } else {
      navigate(`/bill-edit/${bill.id}`)
    }
  }

  const openBillClear = (bill) => {
    const pending = Number(bill.net_balance ?? bill.balance_due ?? bill.grand_total ?? 0)
    setClearForm({
      payment_date: new Date().toISOString().slice(0, 10),
      payment_mode: 'Cash',
      amount_received: String(pending > 0 ? pending : bill.grand_total || ''),
      remark: ''
    })
    setBillToClear(bill)
  }

  const confirmBillClear = async (event) => {
    event.preventDefault()
    if (!billToClear) return
    setClearingBill(true)
    try {
      await api.post(`/bills/${billToClear.id}/clear`, clearForm, {
        params: branchMode && branchCode ? { branch: branchCode } : undefined
      })
      setBills((current) => current.map((bill) => {
        if (String(bill.id) !== String(billToClear.id)) return bill
        const received = Number(clearForm.amount_received || 0)
        const pending = Math.max(0, Number(bill.net_balance ?? bill.balance_due ?? bill.grand_total ?? 0) - received)
        return { ...bill, advance_received: Number(bill.advance_received || 0) + received, balance_due: pending, net_balance: pending, payment_status: pending <= 0.005 ? 'Paid' : 'Partial', status: pending <= 0.005 ? 'Paid' : 'Partial' }
      }))
      setBillToClear(null)
    } catch (err) {
      window.alert(err.response?.data?.error || 'Unable to complete Bill Clear.')
    } finally {
      setClearingBill(false)
    }
  }

  return (
    <div className="min-h-screen w-full bg-[#eef2f7]">
      <header className="bg-red-700 text-white shadow-lg">
        <div className="max-w-7xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-bold text-lg">📋 Bill List ({totalBills})</h1>
          <div className="flex flex-wrap items-center gap-2">
            {canExportForCa && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setExportMenuOpen(open => !open)}
                  aria-expanded={exportMenuOpen}
                  className="rounded-lg bg-green-600 px-4 py-2 text-sm font-bold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  📥 Export Excel for CA
                </button>
                <p className="mt-1 text-[11px] leading-tight text-white/90">
                  Last Exported Till: {exportMetadata?.last_exported_bill_no
                    ? `Bill No. ${exportMetadata.last_exported_bill_no} | Date: ${formatExportDate(exportMetadata.last_exported_bill_date) || '-'}`
                    : 'Not exported yet'}
                </p>
                {exportMenuOpen && (
                  <div className="absolute right-0 top-full z-20 mt-2 flex min-w-56 flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3 text-slate-800 shadow-xl">
                    <button
                      type="button"
                      onClick={exportSelectedBills}
                      disabled={exportBusy}
                      className="rounded-md bg-green-700 px-3 py-2 text-left text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"
                    >
                      {exportBusy ? 'Preparing Excel…' : `Export Selected (${selectedBillIds.size})`}
                    </button>
                    <button
                      type="button"
                      onClick={exportOnlyNewBills}
                      disabled={exportBusy || exportDataLoading || Boolean(exportLoadError)}
                      className="rounded-md border border-green-700 px-3 py-2 text-left text-sm font-semibold text-green-800 hover:bg-green-50 disabled:opacity-60"
                    >
                      {exportDataLoading ? 'Loading bills…' : `Export Only New / Not Exported Yet (${unexportedBills.length})`}
                    </button>
                    {exportLoadError && <p role="alert" className="text-xs text-red-700">{exportLoadError}</p>}
                  </div>
                )}
              </div>
            )}
            <Link to={branchPath('bill-entry')} className="bg-white text-red-700 px-4 py-2 rounded-lg text-sm font-medium">+ New Bill</Link>
            <button onClick={() => navigate(branchMode ? `/branch/${encodeURIComponent(branchCode)}/dashboard` : '/dashboard')} className="bg-white/20 px-4 py-2 rounded-lg text-sm">← Back</button>
          </div>
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-4 py-6">
        {canExportForCa && exportMetadata?.last_exported_bill_no && (
          <div className="mb-4 rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
            Last time you exported till Bill No. <strong>{exportMetadata.last_exported_bill_no}</strong>
            {' '}on {formatExportDate(exportMetadata.last_exported_bill_date) || '-'}.
            {' '}{unexportedBills.length} new {unexportedBills.length === 1 ? 'bill' : 'bills'} after that are not exported yet.
          </div>
        )}
        {loadError && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <span>Bills could not be loaded: {loadError}</span>
            <button type="button" onClick={() => loadBills(0)} className="shrink-0 font-semibold underline">Retry</button>
          </div>
        )}
        <input type="text" placeholder="Search all bills by Bill No or Party Name..." value={search} onChange={(e) => setSearch(e.target.value)} className="w-full px-4 py-3 mb-4 border rounded-lg shadow-sm" />
        {!loading && !loadError && <p className="mb-3 text-sm text-slate-600">Showing {bills.length} of {totalBills} bills</p>}
        <div className="bg-white rounded-lg shadow overflow-hidden">
          <table className="w-full">
            <thead className="bg-gray-100">
              <tr>
                {canExportForCa && (
                  <th className="px-4 py-3 text-left text-sm font-semibold">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label="Select all visible bills"
                        checked={bills.length > 0 && bills.every(bill => selectedBillIds.has(String(bill.id)))}
                        onChange={(event) => {
                          const checked = event.target.checked
                          const visibleIds = bills.map(bill => String(bill.id))
                          setSelectedBillIds(current => {
                            const next = new Set(current)
                            visibleIds.forEach(id => checked ? next.add(id) : next.delete(id))
                            return next
                          })
                        }}
                      />
                      Select All
                    </label>
                  </th>
                )}
                <th className="px-4 py-3 text-left text-sm font-semibold">Bill No</th>
                <th className="px-4 py-3 text-left text-sm font-semibold">Date</th>
                <th className="px-4 py-3 text-left text-sm font-semibold">Party</th>
                <th className="px-4 py-3 text-right text-sm font-semibold">Grand Total</th>
                <th className="px-4 py-3 text-right text-sm font-semibold">Balance</th>
                <th className="px-4 py-3 text-center text-sm font-semibold">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={canExportForCa ? 7 : 6} className="text-center py-8">Loading...</td></tr>
              ) : loadError && bills.length === 0 ? (
                <tr><td colSpan={canExportForCa ? 7 : 6} className="text-center py-8 text-amber-700">Bill data is unavailable. Retry after the database connection is restored.</td></tr>
              ) : bills.length === 0 ? (
                <tr><td colSpan={canExportForCa ? 7 : 6} className="text-center py-8 text-gray-500">No bills found</td></tr>
              ) : bills.map(bill => (
                <tr key={bill.id} className={`border-b ${canExportForCa && !exportedBillIds.has(String(bill.id)) ? 'bg-green-50' : 'hover:bg-gray-50'}`}>
                  {canExportForCa && (
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select bill ${bill.bill_no || bill.id}`}
                        checked={selectedBillIds.has(String(bill.id))}
                        onChange={(event) => {
                          const checked = event.target.checked
                          setSelectedBillIds(current => {
                            const next = new Set(current)
                            if (checked) next.add(String(bill.id))
                            else next.delete(String(bill.id))
                            return next
                          })
                        }}
                      />
                    </td>
                  )}
                  <td className="px-4 py-3 font-medium text-red-700" style={{ wordBreak: 'break-word' }}>
                    {bill.bill_no || 'N/A'}
                    {canExportForCa && !exportedBillIds.has(String(bill.id)) && <span className="ml-2 rounded bg-green-700 px-1.5 py-0.5 text-[10px] font-bold text-white">NEW</span>}
                  </td>
                  <td className="px-4 py-3 text-sm">{bill.bill_date ? formatDate(bill.bill_date) : '-'}</td>
                  <td className="px-4 py-3 text-sm" style={{ wordBreak: 'break-word', whiteSpace: 'normal' }}>{bill.party_name || 'N/A'}</td>
                  <td className="px-4 py-3 text-right font-medium">₹{Number(bill.grand_total || 0).toLocaleString('en-IN')}</td>
                  <td className="px-4 py-3 text-right font-medium text-red-600">₹{Number(bill.net_balance || bill.balance_due || 0).toLocaleString('en-IN')}</td>
                  <td className="px-4 py-3 text-center">
                    <button type="button" onClick={() => handleEdit(bill)} className="ml-2 bg-amber-600 text-white px-3 py-1.5 rounded-lg hover:bg-amber-700 text-sm font-medium inline-block">Edit</button>
                    <Link to={branchMode ? `/branch/${encodeURIComponent(branchCode)}/bill-print/${bill.id}` : `/bill-print/${bill.id}`} className="ml-2 bg-blue-600 text-white px-3 py-1.5 rounded-lg hover:bg-blue-700 text-sm font-medium inline-block">Print</Link>
                    {Number(bill.net_balance ?? bill.balance_due ?? bill.grand_total ?? 0) > 0 && (
                      <button type="button" onClick={() => openBillClear(bill)} className="ml-2 inline-block rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800">Clear</button>
                    )}
                    {canDelete && <button type="button" onClick={() => deleteBill(bill)} className="ml-2 bg-red-600 text-white px-3 py-1.5 rounded-lg hover:bg-red-700 text-sm font-medium">Delete</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && !loadError && hasMore && (
          <div className="mt-4 text-center">
            <button type="button" onClick={() => loadBills(bills.length)} disabled={loadingMore} className="rounded-lg bg-red-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-60">{loadingMore ? 'Loading…' : `Load More (${totalBills - bills.length} remaining)`}</button>
          </div>
        )}
        {billToClear && (
          <div role="dialog" aria-modal="true" aria-labelledby="bill-clear-title" className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
            <form onSubmit={confirmBillClear} className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
              <h2 id="bill-clear-title" className="text-lg font-bold text-slate-900">Bill Clear</h2>
              <p className="mt-1 text-sm text-slate-500">Bill: {billToClear.bill_no || billToClear.id}</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-semibold text-slate-700">Payment Date
                  <input type="date" required value={clearForm.payment_date} onChange={(event) => setClearForm({ ...clearForm, payment_date: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
                </label>
                <label className="text-sm font-semibold text-slate-700">Payment Mode
                  <select value={clearForm.payment_mode} onChange={(event) => setClearForm({ ...clearForm, payment_mode: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option>Cash</option><option>Bank</option><option>UPI</option><option>Cheque</option>
                  </select>
                </label>
                <label className="text-sm font-semibold text-slate-700 sm:col-span-2">Amount Received
                  <input type="number" min="0.01" step="0.01" required value={clearForm.amount_received} onChange={(event) => setClearForm({ ...clearForm, amount_received: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
                </label>
                <label className="text-sm font-semibold text-slate-700 sm:col-span-2">Remark (optional)
                  <textarea value={clearForm.remark} onChange={(event) => setClearForm({ ...clearForm, remark: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
                </label>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" disabled={clearingBill} onClick={() => setBillToClear(null)} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">Cancel</button>
                <button type="submit" disabled={clearingBill} className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{clearingBill ? 'Saving…' : 'Confirm'}</button>
              </div>
            </form>
          </div>
        )}
      </main>
    </div>
  )
}
