import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import api from '../api'

const HEADERS = [
  'Sr. No.', 'Bill Date', 'Bill No.', 'Branch', 'Bill To Party Name',
  'Bill To Party GST No.', 'PO. No.', 'Vehicle No.', 'Bilty No. (LR No.)',
  'From Party Name + City', 'To Party Name + City', 'Taxable Amount',
  'Bill Amount / Grand Total', 'Advance Received', 'Balance Amount'
]
const CA_PREVIEW_CACHE_TTL_MS = 15_000
const caPreviewCache = new Map()

function caManualStorageKey(month) {
  return `btc-ca-manual-overrides:${month}`
}

function caExportStorageKey(month) {
  return `btc-ca-exported-bills:${month}`
}

function readLocalObject(key) {
  const raw = window.localStorage.getItem(key)
  if (!raw) return {}
  const value = JSON.parse(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Browser mein saved CA details ka format sahi nahi hai.')
  }
  return value
}

function readLocalExportTokens(month) {
  const raw = window.localStorage.getItem(caExportStorageKey(month))
  if (!raw) return []
  const value = JSON.parse(raw)
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error('Browser mein saved CA export list ka format sahi nahi hai.')
  }
  return value
}

function wasExportedLocally(bill, exportedTokens) {
  return exportedTokens.has(`ID:${bill.id}`)
}

function saveLocalExports(month, bills) {
  const exportedTokens = new Set(readLocalExportTokens(month))
  for (const bill of bills) exportedTokens.add(`ID:${bill.id}`)
  window.localStorage.setItem(caExportStorageKey(month), JSON.stringify([...exportedTokens]))
  return [...exportedTokens].filter(token => token.startsWith('ID:')).length
}

function normalizeBillNo(value) {
  return String(value || '').trim().toUpperCase()
}

function isMissingValue(value) {
  const normalized = String(value || '').trim()
  return !normalized || normalized === '-' || normalized === '—'
}

function normalizeGstin(value) {
  return String(value || '').trim().replace(/^GST\s*:\s*/i, '').replace(/\s/g, '').toUpperCase()
}

function getGstinError(value) {
  const rawGstin = String(value || '').trim().replace(/^GST\s*:\s*/i, '')
  if (!rawGstin) return 'GST No. khali hai.'
  if (/\s/.test(rawGstin)) return 'GST No. ke andar extra space hai; spaces hataiye.'
  const gstin = rawGstin.toUpperCase()
  if (gstin.length !== 15) return `GST No. 15 character ka hona chahiye; abhi ${gstin.length} character hain.`
  if (!/^(0[1-9]|[12][0-9]|3[0-8]|97)$/.test(gstin.slice(0, 2))) return 'GST No. ke pehle 2 digit valid state code nahi hain.'
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(gstin.slice(2, 12))) return 'GST No. ke PAN wale 10 character ka format galat hai.'
  if (!/^[1-9A-Z]$/.test(gstin[12])) return 'GST No. ka 13va character entity code galat hai.'
  if (gstin[13] !== 'Z') return 'GST No. ka 14va character Z hona chahiye.'
  if (!/^[0-9A-Z]$/.test(gstin[14])) return 'GST No. ka aakhri checksum character galat hai.'
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let factor = 2
  let sum = 0
  for (let index = 13; index >= 0; index -= 1) {
    const product = alphabet.indexOf(gstin[index]) * factor
    sum += Math.floor(product / 36) + (product % 36)
    factor = factor === 2 ? 1 : 2
  }
  const checksum = alphabet[(36 - (sum % 36)) % 36]
  return gstin[14] === checksum
    ? ''
    : `GST checksum match nahi hai: aakhri character ${gstin[14]} hai; expected ${checksum} hai.`
}

function applyManualOverrides(bill, overrides) {
  const saved = overrides[String(bill.id)] || {}
  const partyGstSource = Object.hasOwn(saved, 'party_gst') ? saved.party_gst : bill.party_gst_source
  const biltyNo = Object.hasOwn(saved, 'bilty_no') ? saved.bilty_no : bill.bilty_no
  return {
    ...bill,
    party_gst_source: partyGstSource || '',
    party_gst: normalizeGstin(partyGstSource),
    party_gst_error: getGstinError(partyGstSource),
    bilty_no: biltyNo || ''
  }
}

function getDuplicateGroups(bills) {
  const grouped = new Map()
  for (const bill of bills) {
    const normalized = normalizeBillNo(bill.bill_no)
    if (!normalized) continue
    const group = grouped.get(normalized) || []
    group.push(bill)
    grouped.set(normalized, group)
  }
  return [...grouped.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([normalized, group]) => ({ normalized, bills: group }))
}

function sortBills(bills) {
  return [...bills].sort((left, right) => (
    String(left.bill_date || '').localeCompare(String(right.bill_date || ''))
      || Number(left.id) - Number(right.id)
  ))
}

async function fetchCaPreview(month, offset) {
  const key = `${month}:${offset}`
  const cached = caPreviewCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.data
  const response = await api.get(`/ca-sheets/${month}`, { params: { limit: 50, offset } })
  caPreviewCache.set(key, { data: response.data, expiresAt: Date.now() + CA_PREVIEW_CACHE_TTL_MS })
  return response.data
}

function clearCaPreviewCache(month) {
  for (const key of caPreviewCache.keys()) {
    if (key.startsWith(`${month}:`)) caPreviewCache.delete(key)
  }
}

function currentPreviousMonth() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  const previous = new Date(Date.UTC(Number(values.year), Number(values.month) - 2, 1))
  return `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}`
}

function dateSerial(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return ''
  return (Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - Date.UTC(1899, 11, 30)) / 86400000
}

function columnName(index) {
  let name = ''
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    name = String.fromCharCode(65 + ((number - 1) % 26)) + name
  }
  return name
}

function buildWorkbook(bills, XLSX) {
  const rows = [HEADERS]
  bills.forEach((bill, index) => {
    const rowNumber = index + 2
    rows.push([
      index + 1,
      dateSerial(bill.bill_date),
      bill.bill_no || '',
      bill.branch || '',
      String(bill.party_name || '').trim().toUpperCase(),
      bill.party_gst_source ?? bill.party_gst ?? '',
      bill.po_no || '',
      isMissingValue(bill.vehicle_no) ? 'VEHICLE NO NAHI HAI' : bill.vehicle_no,
      isMissingValue(bill.bilty_no) ? 'BILTY NAHI HAI' : String(bill.bilty_no).trim(),
      bill.consignor_label || '',
      bill.consignee_label || '',
      Number(bill.taxable_amount) || 0,
      Number(bill.grand_total) || 0,
      Number(bill.advance_received) || 0,
      { t: 'n', f: `M${rowNumber}-N${rowNumber}`, v: (Number(bill.grand_total) || 0) - (Number(bill.advance_received) || 0) }
    ])
  })

  const totalRowNumber = bills.length + 2
  const totalRow = Array(HEADERS.length).fill('')
  totalRow[0] = 'TOTAL'
  for (const column of [11, 12, 13, 14]) {
    const letter = columnName(column)
    totalRow[column] = {
      t: 'n',
      f: `SUM(${letter}2:${letter}${totalRowNumber - 1})`,
      v: bills.reduce((sum, bill) => {
        if (column === 11) return sum + (Number(bill.taxable_amount) || 0)
        if (column === 12) return sum + (Number(bill.grand_total) || 0)
        if (column === 13) return sum + (Number(bill.advance_received) || 0)
        return sum + (Number(bill.grand_total) || 0) - (Number(bill.advance_received) || 0)
      }, 0)
    }
  }
  rows.push(totalRow)

  const worksheet = XLSX.utils.aoa_to_sheet(rows)
  const lastDataRow = bills.length + 1
  const lastColumn = columnName(HEADERS.length - 1)
  const headerStyle = {
    fill: { patternType: 'solid', fgColor: { rgb: '17365D' } },
    font: { bold: true, color: { rgb: 'FFFFFF' } },
    alignment: { vertical: 'center', wrapText: true }
  }
  const totalStyle = { font: { bold: true }, fill: { patternType: 'solid', fgColor: { rgb: 'DCE6F1' } } }

  for (let column = 0; column < HEADERS.length; column += 1) {
    worksheet[`${columnName(column)}1`].s = headerStyle
    worksheet[`${columnName(column)}${totalRowNumber}`].s = totalStyle
  }
  for (let row = 2; row <= lastDataRow; row += 1) {
    worksheet[`B${row}`].z = 'dd-mm-yyyy'
    worksheet[`C${row}`].s = { font: { bold: true } }
    if (bills[row - 2].bill_no === 'BILL NO NAHI HAI') {
      worksheet[`C${row}`].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } }, font: { bold: true, color: { rgb: '9A6700' } } }
    }
    if (bills[row - 2].party_gst_error) {
      worksheet[`F${row}`].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } }, font: { bold: true, color: { rgb: '9A6700' } } }
    }
    if (isMissingValue(bills[row - 2].vehicle_no) || bills[row - 2].vehicle_no === 'VEHICLE NO NAHI HAI') {
      worksheet[`H${row}`].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } }, font: { bold: true, color: { rgb: '9A6700' } } }
    }
    if (isMissingValue(bills[row - 2].bilty_no) || bills[row - 2].bilty_no === 'BILTY NAHI HAI') {
      worksheet[`I${row}`].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } }, font: { bold: true, color: { rgb: '9A6700' } } }
    }
    for (const column of ['L', 'M', 'N', 'O']) worksheet[`${column}${row}`].z = '#,##,##0.00'
    for (const column of ['E', 'F', 'G', 'I', 'J', 'K']) {
      const cell = worksheet[`${column}${row}`]
      if (cell) cell.s = { ...(cell.s || {}), alignment: { vertical: 'top', wrapText: true } }
    }
  }
  for (const column of ['L', 'M', 'N', 'O']) worksheet[`${column}${totalRowNumber}`].z = '#,##,##0.00'
  worksheet['!cols'] = HEADERS.map((header, column) => ({
    wch: Math.min(42, Math.max(header.length + 2, ...rows.slice(1).map(row => String(row[column]?.v ?? row[column] ?? '').length + 2)))
  }))
  worksheet['!autofilter'] = { ref: `A1:${lastColumn}${lastDataRow}` }
  worksheet['!margins'] = { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 }
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Bills for CA')
  return workbook
}

function downloadWorkbook(workbook, filename, XLSX, zip) {
  const archive = zip.unzipSync(new Uint8Array(XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })))
  const sheetPath = Object.keys(archive).find(path => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))
  if (!sheetPath) throw new Error('Excel worksheet XML was not created.')
  const sheetXml = zip.strFromU8(archive[sheetPath])
  let frozenSheetXml = sheetXml.replace(
    /<sheetView([^>]*)\/>/,
    '<sheetView$1><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A3" sqref="A3"/></sheetView>'
  )
  if (frozenSheetXml === sheetXml) throw new Error('Unable to freeze the first two Excel rows.')
  frozenSheetXml = frozenSheetXml.replace(
    /(<worksheet\b[^>]*>)/,
    '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
  )
  const pageSetup = '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0" paperSize="9"/>'
  if (/<pageMargins\b[^>]*\/>/.test(frozenSheetXml)) {
    frozenSheetXml = frozenSheetXml.replace(/(<pageMargins\b[^>]*\/>)/, `$1${pageSetup}`)
  } else if (/<ignoredErrors\b/.test(frozenSheetXml)) {
    frozenSheetXml = frozenSheetXml.replace(/<ignoredErrors\b/, `${pageSetup}<ignoredErrors`)
  } else {
    frozenSheetXml = frozenSheetXml.replace('</worksheet>', `${pageSetup}</worksheet>`)
  }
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

export default function CaBills() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [month, setMonth] = useState(searchParams.get('month') || currentPreviousMonth)
  const [preview, setPreview] = useState(null)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [preparingExport, setPreparingExport] = useState(false)
  const [downloadingLatest, setDownloadingLatest] = useState(false)
  const [error, setError] = useState('')
  const [generationMessage, setGenerationMessage] = useState('')
  const [generateConfirmationOpen, setGenerateConfirmationOpen] = useState(false)
  const [exportBills, setExportBills] = useState([])
  const [editingManualField, setEditingManualField] = useState(null)
  const [savingManualField, setSavingManualField] = useState(false)
  const [slowGeneration, setSlowGeneration] = useState(false)
  const [slowPreparation, setSlowPreparation] = useState(false)

  const loadPreview = useCallback(async (pageOffset = 0, append = false) => {
    setLoading(true)
    setError('')
    try {
      const response = await fetchCaPreview(month, pageOffset)
      const overrides = readLocalObject(caManualStorageKey(month))
      const localExportTokens = new Set(readLocalExportTokens(month))
      const bills = (response.bills || [])
        .filter(bill => !wasExportedLocally(bill, localExportTokens))
        .map(bill => applyManualOverrides(bill, overrides))
      const issues = (response.issues || []).flatMap(issue => {
        if (issue.message === 'Ye Bill pehle se add hai') return []
        if (localExportTokens.has(normalizeBillNo(issue.bill_no)) || localExportTokens.has(`ID:${issue.bill_id}`)) return []
        const saved = overrides[String(issue.bill_id)] || {}
        if (issue.field === 'Bilty No. (LR No.)' && saved.bilty_no) return []
        if (issue.field === 'Bill To Party GST No.' && saved.party_gst) {
          const gstError = getGstinError(saved.party_gst)
          return gstError ? [{ ...issue, current_value: saved.party_gst, message: gstError }] : []
        }
        return [issue]
      })
      const locallyExportedCount = Math.min(
        [...localExportTokens].filter(token => token.startsWith('ID:')).length,
        Number(response.total_bills || 0)
      )
      const totalBills = Math.max(0, Number(response.total_bills || 0) - locallyExportedCount)
      const data = {
        ...response,
        bills,
        issues,
        total_bills: totalBills,
        exported_count: Number(response.exported_count || 0) + locallyExportedCount,
        has_more: response.has_more || pageOffset + bills.length < totalBills,
        can_generate: totalBills > 0
      }
      setPreview(current => {
        if (!append || !current) return data
        const existingIds = new Set(current.bills.map(bill => String(bill.id)))
        return { ...data, bills: [...current.bills, ...data.bills.filter(bill => !existingIds.has(String(bill.id)))] }
      })
    } catch (requestError) {
      console.error('Unable to load the CA sheet preview:', requestError)
      setError(requestError.response?.data?.error || requestError.message || 'CA sheet preview load nahi ho paya.')
      setPreview(null)
    } finally {
      setLoading(false)
    }
  }, [month])

  useEffect(() => {
    setSearchParams({ month }, { replace: true })
    loadPreview(offset, offset > 0)
  }, [loadPreview, month, offset, setSearchParams])

  const monthLabel = useMemo(() => {
    const date = new Date(`${month}-01T00:00:00`)
    return Number.isNaN(date.getTime()) ? month : date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  }, [month])
  const issues = preview?.issues || []
  const duplicateCount = getDuplicateGroups(exportBills).reduce((count, group) => count + group.bills.length - 1, 0)
  const missingBiltyCount = exportBills.filter(bill => isMissingValue(bill.bilty_no)).length

  const openManualEditor = (bill, field) => {
    setEditingManualField({
      billId: String(bill.id),
      field,
      value: field === 'party_gst' ? (bill.party_gst_source ?? bill.party_gst ?? '') : (bill.bilty_no || '')
    })
  }

  const editIssue = (issue) => {
    if (issue.field === 'Bilty No. (LR No.)') {
      setEditingManualField({ billId: String(issue.bill_id), field: 'bilty_no', value: issue.current_value || '' })
      return
    }
    if (issue.field === 'Bill To Party GST No.') {
      setEditingManualField({ billId: String(issue.bill_id), field: 'party_gst', value: issue.current_value || '' })
      return
    }
    setError('Is field ko CA override se edit nahi kiya ja sakta. Original Bill ko system is flow mein update nahi karega.')
  }

  const saveManualField = async (event) => {
    event.preventDefault()
    if (!editingManualField || savingManualField) return
    setSavingManualField(true)
    setError('')
    try {
      const value = String(editingManualField.value || '').trim()
      if (!value) throw new Error(`${editingManualField.field === 'bilty_no' ? 'Bilty No.' : 'GST No.'} khali nahi ho sakta.`)
      const field = editingManualField.field
      if (field === 'party_gst') {
        const gstError = getGstinError(value)
        if (gstError) throw new Error(gstError)
      }
      const overrides = readLocalObject(caManualStorageKey(month))
      overrides[editingManualField.billId] = {
        ...overrides[editingManualField.billId],
        [field]: field === 'party_gst' ? normalizeGstin(value) : value
      }
      window.localStorage.setItem(caManualStorageKey(month), JSON.stringify(overrides))
      clearCaPreviewCache(month)
      setEditingManualField(null)
      setGenerationMessage('Detail isi browser mein save hui. Original Bill aur database unchanged hain.')
      setOffset(0)
      await loadPreview(0)
    } catch (requestError) {
      console.error('Unable to save the manual CA field:', requestError)
      setError(requestError.message || 'Manual CA field browser mein save nahi ho paya.')
    } finally {
      setSavingManualField(false)
    }
  }

  const downloadSheet = async (bills) => {
    if (generating) return
    setGenerating(true)
    setSlowGeneration(false)
    setError('')
    setGenerationMessage('')
    setGenerateConfirmationOpen(false)
    const slowTimer = window.setTimeout(() => setSlowGeneration(true), 5000)
    try {
      const [xlsxModule, zip] = await Promise.all([import('xlsx-js-style'), import('fflate')])
      await new Promise(resolve => window.setTimeout(resolve, 0))
      const XLSX = xlsxModule.default || xlsxModule
      const workbook = buildWorkbook(bills, XLSX)
      downloadWorkbook(workbook, `BTC_Bills_for_CA_${month}.xlsx`, XLSX, zip)
      const locallyExportedCount = saveLocalExports(month, bills)
      clearCaPreviewCache(month)
      setGenerationMessage(`${bills.length} bills ki Excel download hui. Export status isi browser mein save hai; bill database mein koi write nahi hui (${locallyExportedCount} bill local export list mein).`)
      setOffset(0)
      await loadPreview(0)
    } catch (requestError) {
      console.error('CA sheet generation failed:', requestError)
      setError(requestError.message || 'Excel sheet generate nahi hui.')
    } finally {
      window.clearTimeout(slowTimer)
      setGenerating(false)
      setSlowGeneration(false)
    }
  }

  const requestGenerate = async () => {
    if (generating || preparingExport) return
    setPreparingExport(true)
    setSlowPreparation(false)
    setError('')
    setGenerationMessage('')
    const slowTimer = window.setTimeout(() => setSlowPreparation(true), 5000)
    try {
      const response = await api.get(`/ca-sheets/${month}/export-data`, { timeout: 30_000 })
      const localExportTokens = new Set(readLocalExportTokens(month))
      const bills = (response.data?.bills || [])
        .filter(bill => !wasExportedLocally(bill, localExportTokens))
        .map(bill => ({ ...bill, party_gst_source: bill.party_gst_source ?? bill.party_gst ?? '' }))
      setExportBills(sortBills(bills))
      setGenerateConfirmationOpen(true)
    } catch (requestError) {
      console.error('Unable to prepare the CA Excel download:', requestError)
      setError(requestError.response?.data?.error || (requestError.code === 'ECONNABORTED' ? '30 second mein bills load nahi hue; server/database ne samay par jawab nahi diya.' : requestError.message) || 'Bills Excel ke liye load nahi ho paye.')
    } finally {
      window.clearTimeout(slowTimer)
      setPreparingExport(false)
      setSlowPreparation(false)
    }
  }

  const downloadLatestSheet = async () => {
    if (downloadingLatest) return
    setDownloadingLatest(true)
    setError('')
    try {
      const [xlsxModule, zip, response] = await Promise.all([
        import('xlsx-js-style'),
        import('fflate'),
        api.get(`/ca-sheets/${month}/latest`)
      ])
      const XLSX = xlsxModule.default || xlsxModule
      const bills = response.data?.bills
      if (!Array.isArray(bills) || !bills.length) throw new Error('Last generated sheet mein bills nahi mile.')
      downloadWorkbook(buildWorkbook(bills, XLSX), `BTC_Bills_for_CA_${month}_LAST.xlsx`, XLSX, zip)
    } catch (requestError) {
      console.error('Unable to download the last generated CA sheet:', requestError)
      setError(requestError.response?.data?.error || requestError.message || 'Pichhli sheet download nahi hui.')
    } finally {
      setDownloadingLatest(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="bg-[#17365d] text-white shadow">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-4">
          <div>
            <h1 className="text-xl font-bold">Bills for CA</h1>
            <p className="mt-1 text-sm text-blue-100">Mahine ke hisaab se bills check karke Excel sheet banayein. Corrections aur export list sirf isi browser mein save hoti hain.</p>
          </div>
          <Link to="/bills" className="rounded-lg bg-white/15 px-4 py-2 text-sm font-semibold hover:bg-white/25">← Bill List</Link>
        </div>
      </header>
      <main className="mx-auto max-w-7xl space-y-5 px-4 py-6">
        <section className="flex flex-wrap items-end justify-between gap-4 rounded-xl bg-white p-5 shadow-sm">
          <label className="text-sm font-semibold text-slate-700">Sheet ka mahina
            <input
              aria-label="CA sheet month"
              type="month"
              value={month}
              onChange={event => {
                if (event.target.value) {
                  setPreview(null)
                  setOffset(0)
                  setMonth(event.target.value)
                }
              }}
              className="mt-1 block rounded-lg border border-slate-300 px-3 py-2"
            />
          </label>
          <div className="text-sm text-slate-600">
            {preview && <span>{preview.start_date} se {preview.end_date} tak · {preview.exported_count} bill pehle bheje gaye · {preview.total_bills} naye bill</span>}
            {preview?.generated_count > 0 && <span className="ml-2 font-semibold text-emerald-700">Pichhli sheet: {preview.generated_count} baar generate hui</span>}
          </div>
        </section>

        {error && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
        {generationMessage && <div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{generationMessage}</div>}

        {issues.length > 0 && (
          <section className="rounded-xl border border-amber-300 bg-amber-50 p-5">
            <h2 className="font-bold text-amber-950">Excel mein review karne wali details</h2>
            <ul className="mt-3 space-y-2 text-sm text-amber-900">
              {issues.map((issue, index) => (
                <li key={`${issue.bill_no}-${issue.field}-${index}`} className="rounded-md bg-white/70 px-3 py-2">
                  <strong>{issue.bill_no}</strong> · {issue.field}: {issue.message}
                  {issue.field === 'Bilty No. (LR No.)' || issue.field === 'Bill To Party GST No.' ? (
                    <button type="button" onClick={() => editIssue(issue)} className="ml-3 font-bold text-blue-700 underline">Yahin bharein</button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="overflow-hidden rounded-xl bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-bold text-slate-900">{monthLabel} ke naye bills</h2>
              <p className="text-sm text-slate-500">Bill Date ke order mein · incomplete bill ke liye export option chunein</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {preview?.generated_count > 0 && (
                <button type="button" onClick={downloadLatestSheet} disabled={downloadingLatest} className="rounded-lg border border-emerald-700 px-4 py-2.5 text-sm font-bold text-emerald-800 disabled:opacity-50">
                  {downloadingLatest ? 'Download ho raha hai…' : 'Last Generated Sheet Download'}
                </button>
              )}
              <button
                type="button"
                onClick={requestGenerate}
                className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-800"
              >
                {generating || preparingExport ? 'Sheet ban rahi hai…' : 'Final / Generate Excel'}
              </button>
            </div>
          </div>
          {(generating || preparingExport) && <p role="status" className="border-b border-emerald-100 bg-emerald-50 px-5 py-3 text-sm font-semibold text-emerald-800">{slowGeneration || slowPreparation ? 'Sheet ban rahi hai... 50% ho gaya...' : 'Sheet ban rahi hai...'}</p>}
          {loading ? <p className="p-8 text-center text-slate-500">Bills check ho rahe hain…</p> : !preview?.bills?.length ? (
            <p className="p-8 text-center text-slate-500">Is mahine koi naya bill nahi hai.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-100 text-xs uppercase text-slate-600">
                  <tr>{['Bill Date', 'Bill No.', 'Branch', 'Bill To Party', 'GST No.', 'Vehicle No.', 'Bilty No.'].map(title => <th key={title} className="whitespace-nowrap px-4 py-3">{title}</th>)}</tr>
                </thead>
                <tbody>
                  {preview.bills.map(bill => (
                    <tr key={bill.id} className="border-t border-slate-100">
                      <td className="whitespace-nowrap px-4 py-3">{String(bill.bill_date || '').slice(0, 10).split('-').reverse().join('-')}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-bold">{bill.bill_no || '—'}</td>
                      <td className="px-4 py-3">{bill.branch || '—'}</td>
                      <td className="px-4 py-3">{String(bill.party_name || '').toUpperCase() || '—'}</td>
                      <td className={`px-4 py-3 ${bill.party_gst_error ? 'bg-yellow-100 text-amber-900' : ''}`}>
                        {editingManualField?.billId === String(bill.id) && editingManualField.field === 'party_gst' ? (
                          <form onSubmit={saveManualField} className="min-w-56 space-y-1">
                            <input aria-label={`GST No. for ${bill.bill_no}`} autoFocus value={editingManualField.value} onChange={event => setEditingManualField(current => ({ ...current, value: event.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1" />
                            <div className="flex gap-2">
                              <button type="submit" disabled={savingManualField} className="rounded bg-emerald-700 px-2 py-1 text-xs font-bold text-white disabled:opacity-50">{savingManualField ? 'Saving…' : 'SAVE'}</button>
                              <button type="button" disabled={savingManualField} onClick={() => setEditingManualField(null)} className="rounded border px-2 py-1 text-xs font-bold">CANCEL</button>
                            </div>
                          </form>
                        ) : (
                          <button type="button" onClick={() => openManualEditor(bill, 'party_gst')} className="text-left font-semibold underline decoration-dotted underline-offset-2">
                            {bill.party_gst || 'GST NAHI HAI'}
                          </button>
                        )}
                        {bill.party_gst_error && <p className="mt-1 text-xs font-semibold">{bill.party_gst_error}</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">{bill.vehicle_no || '—'}</td>
                      <td className={`px-4 py-3 ${isMissingValue(bill.bilty_no) ? 'bg-yellow-100 font-bold text-amber-900' : ''}`}>
                        {editingManualField?.billId === String(bill.id) && editingManualField.field === 'bilty_no' ? (
                          <form onSubmit={saveManualField} className="min-w-48 space-y-1">
                            <input aria-label={`Bilty No. for ${bill.bill_no}`} autoFocus value={editingManualField.value} onChange={event => setEditingManualField(current => ({ ...current, value: event.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1" />
                            <div className="flex gap-2">
                              <button type="submit" disabled={savingManualField} className="rounded bg-emerald-700 px-2 py-1 text-xs font-bold text-white disabled:opacity-50">{savingManualField ? 'Saving…' : 'SAVE'}</button>
                              <button type="button" disabled={savingManualField} onClick={() => setEditingManualField(null)} className="rounded border px-2 py-1 text-xs font-bold">CANCEL</button>
                            </div>
                          </form>
                        ) : (
                          <button type="button" onClick={() => openManualEditor(bill, 'bilty_no')} className="text-left font-semibold underline decoration-dotted underline-offset-2">
                            {isMissingValue(bill.bilty_no) ? 'BILTY NAHI HAI' : bill.bilty_no}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!loading && preview?.has_more && (
            <div className="border-t border-slate-100 p-4 text-center">
              <button type="button" onClick={() => setOffset(current => current + 50)} disabled={loading} className="rounded-lg border border-slate-300 px-5 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">
                {loading ? 'Loading…' : 'Agale 50 bills dekhein'}
              </button>
            </div>
          )}
        </section>
      </main>
      {generateConfirmationOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="ca-generate-confirmation-title" className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 p-4">
          <section className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <h2 id="ca-generate-confirmation-title" className="text-lg font-bold text-slate-900">
              {duplicateCount} Bill Duplicate hai, {missingBiltyCount} Bill me Bilty khali hai. Kya karna hai?
            </h2>
            <button type="button" onClick={() => downloadSheet(exportBills)} className="mt-4 w-full rounded-lg bg-emerald-700 p-3 text-sm font-bold text-white hover:bg-emerald-800">
              SHEET BANA DO
            </button>
          </section>
        </div>
      )}
      {editingManualField && !preview?.bills?.some(bill => String(bill.id) === editingManualField.billId) && (
        <div role="dialog" aria-modal="true" aria-labelledby="ca-manual-field-title" className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={saveManualField} className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <h2 id="ca-manual-field-title" className="text-lg font-bold text-slate-900">
              {editingManualField.field === 'bilty_no' ? 'Bilty No. bharein' : 'Bill To GST No. bharein'}
            </h2>
            <input
              autoFocus
              aria-label={editingManualField.field === 'bilty_no' ? 'Bilty No.' : 'Bill To GST No.'}
              value={editingManualField.value}
              onChange={event => setEditingManualField(current => ({ ...current, value: event.target.value }))}
              className="mt-3 w-full rounded border border-slate-300 px-3 py-2"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" disabled={savingManualField} onClick={() => setEditingManualField(null)} className="rounded border border-slate-300 px-4 py-2 text-sm font-bold disabled:opacity-50">CANCEL</button>
              <button type="submit" disabled={savingManualField} className="rounded bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{savingManualField ? 'Saving…' : 'SAVE'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
