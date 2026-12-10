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
      bill.party_gst_error
        ? 'GST GALAT HAI'
        : String(bill.party_gst || '').trim().replace(/^GST\s*:\s*/i, '').replace(/\s/g, '').toUpperCase(),
      bill.po_no || '',
      bill.vehicle_no || 'VEHICLE NO NAHI HAI',
      String(bill.bilty_no || '').trim() || 'BILTY NAHI HAI',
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
    if (bills[row - 2].party_gst_error) {
      worksheet[`F${row}`].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } }, font: { bold: true, color: { rgb: '9A6700' } } }
    }
    if (!String(bills[row - 2].vehicle_no || '').trim() || bills[row - 2].vehicle_no === 'VEHICLE NO NAHI HAI') {
      worksheet[`H${row}`].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } }, font: { bold: true, color: { rgb: '9A6700' } } }
    }
    if (!String(bills[row - 2].bilty_no || '').trim() || bills[row - 2].bilty_no === 'BILTY NAHI HAI') {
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
  const [downloadingLatest, setDownloadingLatest] = useState(false)
  const [error, setError] = useState('')
  const [generationMessage, setGenerationMessage] = useState('')
  const [generateChoiceOpen, setGenerateChoiceOpen] = useState(false)
  const [editingManualField, setEditingManualField] = useState(null)
  const [savingManualField, setSavingManualField] = useState(false)
  const [slowGeneration, setSlowGeneration] = useState(false)

  const loadPreview = useCallback(async (pageOffset = 0, append = false) => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchCaPreview(month, pageOffset)
      setPreview(current => {
        if (!append || !current) return data
        const existingIds = new Set(current.bills.map(bill => String(bill.id)))
        return { ...data, bills: [...current.bills, ...data.bills.filter(bill => !existingIds.has(String(bill.id)))] }
      })
    } catch (requestError) {
      console.error('Unable to load the CA sheet preview:', requestError)
      setError(requestError.response?.data?.error || 'CA sheet preview load nahi ho paya.')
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
  const incompleteBillCount = new Set(issues
    .filter(issue => issue.field !== 'Bill No.' || issue.message === 'Bill No. khali hai')
    .map(issue => String(issue.bill_id))).size
  const hasMissingBillNo = issues.some(issue => issue.field === 'Bill No.' && issue.message === 'Bill No. khali hai')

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
      await api.put(`/ca-sheets/${month}/bills/${editingManualField.billId}/manual-fields`, {
        [editingManualField.field]: editingManualField.value
      })
      clearCaPreviewCache(month)
      setEditingManualField(null)
      setGenerationMessage('Aapka manual CA field save hua; original Bill record unchanged hai.')
      setOffset(0)
      await loadPreview(0)
    } catch (requestError) {
      console.error('Unable to save the manual CA field:', requestError)
      setError(requestError.response?.data?.error || 'Manual CA field save nahi ho paya.')
    } finally {
      setSavingManualField(false)
    }
  }

  const generateSheet = async (mode = 'strict') => {
    if (!preview?.total_bills || generating) return
    setGenerating(true)
    setSlowGeneration(false)
    setError('')
    setGenerationMessage('')
    setGenerateChoiceOpen(false)
    const slowTimer = window.setTimeout(() => setSlowGeneration(true), 5000)
    try {
      const [xlsxModule, zip] = await Promise.all([import('xlsx-js-style'), import('fflate')])
      const XLSX = xlsxModule.default || xlsxModule
      const response = await api.post(`/ca-sheets/${month}/generate`, { mode })
      const bills = response.data?.bills
      if (!Array.isArray(bills) || !bills.length) throw new Error('Server ne generated bills nahi bheje.')
      const workbook = buildWorkbook(bills, XLSX)
      downloadWorkbook(workbook, `BTC_Bills_for_CA_${month}.xlsx`, XLSX, zip)
      clearCaPreviewCache(month)
      const skipped = response.data?.skipped_bill_nos || []
      setGenerationMessage(
        skipped.length
          ? `${bills.length} bills ki sheet download hui; ${skipped.length} incomplete bills is export mein skip rahe.`
          : `${bills.length} bills generate karke CA Sheet me lock kar diye gaye.`
      )
      setOffset(0)
      await loadPreview(0)
    } catch (requestError) {
      console.error('CA sheet generation failed:', requestError)
      const responseIssues = requestError.response?.data?.issues
      if (Array.isArray(responseIssues)) setPreview(current => current ? { ...current, issues: responseIssues, can_generate: false } : current)
      setError(requestError.response?.data?.error || requestError.message || 'Excel sheet generate nahi hui.')
    } finally {
      window.clearTimeout(slowTimer)
      setGenerating(false)
      setSlowGeneration(false)
    }
  }

  const requestGenerate = () => {
    if (!preview?.total_bills || generating) return
    const issues = preview.issues || []
    if (issues.some(issue => issue.field === 'Bill No.' && issue.message === 'Ye Bill pehle se add hai')) {
      setError('Duplicate Bill No. mila hai. Duplicate ko alag se theek kiye bina sheet generate nahi hogi.')
      return
    }
    if (issues.length) {
      setGenerateChoiceOpen(true)
      setError('')
      return
    }
    generateSheet('strict')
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
            <p className="mt-1 text-sm text-blue-100">Mahine ke hisaab se bills check karke Excel sheet banayein.</p>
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
            <h2 className="font-bold text-amber-950">Generate karne se pehle in bills ko check karein</h2>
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
                disabled={loading || generating || !preview?.total_bills}
                className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {generating ? 'Sheet ban rahi hai…' : 'Final / Generate Excel'}
              </button>
            </div>
          </div>
          {generating && <p role="status" className="border-b border-emerald-100 bg-emerald-50 px-5 py-3 text-sm font-semibold text-emerald-800">{slowGeneration ? 'Sheet ban rahi hai... 50% ho gaya...' : 'Sheet ban rahi hai...'}</p>}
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
                      <td className={`px-4 py-3 ${String(bill.bilty_no || '').trim() ? '' : 'bg-yellow-100 font-bold text-amber-900'}`}>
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
                            {String(bill.bilty_no || '').trim() || 'BILTY NAHI HAI'}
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
      {generateChoiceOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="ca-generate-choice-title" className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 p-4">
          <section className="w-full max-w-xl rounded-xl bg-white p-5 shadow-xl">
            <h2 id="ca-generate-choice-title" className="text-lg font-bold text-slate-900">Adhure bills mile hain</h2>
            <p className="mt-1 text-sm text-slate-600">{incompleteBillCount} bill mein Bilty, GST ya doosri detail check karni hai. Kaise aage badhein?</p>
            <div className="mt-4 space-y-2">
              <button type="button" onClick={() => {
                const issue = issues.find(item => item.field === 'Bilty No. (LR No.)' || item.field === 'Bill To Party GST No.')
                setGenerateChoiceOpen(false)
                if (issue) editIssue(issue)
                else setError('Is bill ki galti Bilty/GST nahi hai. Option 2 se skip karein ya option 3 se warning ke saath include karein.')
              }} className="w-full rounded-lg border border-slate-300 p-3 text-left text-sm font-bold text-slate-800 hover:bg-slate-50">
                [1] PEHLE GALTI SAHI KARO — Bilty / GST yahin bharein
              </button>
              <button type="button" onClick={() => generateSheet('skip_incomplete')} className="w-full rounded-lg bg-emerald-700 p-3 text-left text-sm font-bold text-white hover:bg-emerald-800">
                [2] ADHURE BILL KO CHHOD KE BANAO — {incompleteBillCount} adhure bill skip karein
              </button>
              <button type="button" disabled={hasMissingBillNo} onClick={() => generateSheet('include_incomplete')} className="w-full rounded-lg bg-amber-600 p-3 text-left text-sm font-bold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50">
                [3] PHIR BHI POORI SHEET BANAO — adhure fields ko warning ke saath include karein
              </button>
              {hasMissingBillNo && <p className="text-xs font-semibold text-red-700">Bill No. khali hone par option 3 available nahi; pehle Bill No. sahi karein ya bill skip karein.</p>}
            </div>
            <div className="mt-4 flex justify-end">
              <button type="button" onClick={() => setGenerateChoiceOpen(false)} className="rounded border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700">CANCEL</button>
            </div>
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
