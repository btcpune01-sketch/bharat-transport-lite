import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api'
import { useAuth } from '../AuthContext'

const MODES = ['Cash', 'Bank', 'UPI', 'Cheque']

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
}

function todayValue() {
  return new Date().toISOString().slice(0, 10)
}

export default function BillClear({ branchMode = false, branchCode }) {
  const { currentUser } = useAuth()
  const navigate = useNavigate()
  const [rows, setRows] = useState([])
  const [totals, setTotals] = useState({ today_total: 0, month_total: 0, total: 0 })
  const [branches, setBranches] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [dateFilter, setDateFilter] = useState('all')
  const [startDate, setStartDate] = useState(todayValue())
  const [endDate, setEndDate] = useState(todayValue())
  const [branchFilter, setBranchFilter] = useState('')
  const [modeFilter, setModeFilter] = useState('')
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({ payment_date: todayValue(), payment_mode: 'Cash', amount_received: '', remark: '' })

  useEffect(() => {
    if (currentUser?.role === 'admin' && !branchMode) {
      api.get('/branches').then(({ data }) => setBranches(data?.data || data || [])).catch(() => setBranches([]))
    }
  }, [currentUser?.role, branchMode])

  const loadRows = async () => {
    setLoading(true)
    setError('')
    try {
      const params = {
        search,
        date_filter: dateFilter,
        ...(dateFilter === 'custom' ? { start_date: startDate, end_date: endDate } : {}),
        ...(modeFilter ? { mode: modeFilter } : {}),
        ...(branchMode && branchCode ? { branch: branchCode } : branchFilter ? { branch: branchFilter } : {})
      }
      const { data } = await api.get('/bill-clear-entries', { params })
      setRows(Array.isArray(data?.data) ? data.data : [])
      setTotals({ today_total: data?.today_total || 0, month_total: data?.month_total || 0, total: data?.total || 0 })
    } catch (requestError) {
      setError(requestError.response?.data?.error || 'Unable to load Bill Clear entries.')
      setRows([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadRows()
  }, [search, dateFilter, startDate, endDate, branchFilter, modeFilter, branchMode, branchCode])

  const filteredRows = useMemo(() => rows, [rows])

  const openEdit = (row) => {
    setEditing(row)
    setEditForm({
      payment_date: row.payment_date ? String(row.payment_date).slice(0, 10) : todayValue(),
      payment_mode: row.payment_mode || 'Cash',
      amount_received: String(row.amount_received || ''),
      remark: row.remark || ''
    })
  }

  const saveEntryEdit = async (event) => {
    event.preventDefault()
    if (!editing) return
    try {
      await api.put(`/bill-clear-entries/${editing.id}`, editForm)
      setEditing(null)
      await loadRows()
    } catch (requestError) {
      window.alert(requestError.response?.data?.error || 'Unable to edit Bill Clear entry.')
    }
  }

  const deleteEntry = async (row) => {
    if (currentUser?.role !== 'admin') return
    if (!window.confirm(`Delete Bill Clear entry ${row.bill_no}?`)) return
    try {
      await api.delete(`/bill-clear-entries/${row.id}`)
      await loadRows()
    } catch (requestError) {
      window.alert(requestError.response?.data?.error || 'Unable to delete Bill Clear entry.')
    }
  }

  const downloadExcel = async () => {
    const xlsxModule = await import('xlsx-js-style')
    const XLSX = xlsxModule.default || xlsxModule
    const worksheet = XLSX.utils.json_to_sheet(filteredRows.map((row) => ({
      'Bill No': row.bill_no,
      'Bilty No': row.bilty_no || '',
      'Party Name': row.party_name || '',
      'Bill Date': row.bill_date || '',
      Branch: row.branch_code || row.branch_name || '',
      'Total Bill Amount': Number(row.total_bill_amount || 0),
      'Amount Received': Number(row.amount_received || 0),
      'Pending Baki': Number(row.pending_balance || 0),
      'Payment Date': row.payment_date || '',
      'Payment Mode': row.payment_mode || '',
      'Received By': row.received_by || '',
      Remark: row.remark || ''
    })))
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Bill Clear')
    XLSX.writeFile(workbook, `Bill_Clear_${todayValue()}.xlsx`)
  }

  const backPath = branchMode && branchCode
    ? `/branch/${encodeURIComponent(branchCode)}/dashboard`
    : '/dashboard'

  return (
    <main className="min-h-screen w-full bg-slate-100 p-4 md:p-6">
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <button type="button" onClick={() => navigate(backPath)} className="mb-2 text-sm font-semibold text-blue-700">← Dashboard</button>
            <h1 className="text-2xl font-bold text-slate-900">Bill Clear</h1>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => window.print()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700">Print</button>
            <button type="button" onClick={downloadExcel} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">Download</button>
          </div>
        </div>

        <section className="mb-5 grid gap-3 md:grid-cols-3">
          {[
            ['Aaj kitna aaya', totals.today_total],
            ['Is mahine kitna aaya', totals.month_total],
            ['Total kitna aaya', totals.total]
          ].map(([label, amount]) => (
            <article key={label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-sm font-medium text-slate-500">{label}</p>
              <p className="mt-2 text-2xl font-bold text-slate-900">{money(amount)}</p>
            </article>
          ))}
        </section>

        <section className="mb-5 grid gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:grid-cols-5">
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search Party / Bill No" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <select value={dateFilter} onChange={(event) => setDateFilter(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="all">Sab Date</option>
            <option value="today">Aaj</option>
            <option value="week">Is hafte</option>
            <option value="month">Is mahine</option>
            <option value="custom">Custom date</option>
          </select>
          {dateFilter === 'custom' && (
            <>
              <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </>
          )}
          {currentUser?.role === 'admin' && !branchMode && (
            <select value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">All Branches</option>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.url_slug || branch.branch_code}>
                  {branch.branch_name || branch.branch_code}
                </option>
              ))}
            </select>
          )}
          <select value={modeFilter} onChange={(event) => setModeFilter(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="">All Modes</option>
            {MODES.map((mode) => <option key={mode} value={mode}>{mode}</option>)}
          </select>
        </section>

        {error && <p role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-sm text-red-700">{error}</p>}
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[1200px] text-left text-sm">
            <thead className="bg-slate-100 text-slate-700">
              <tr>
                {['Bill No', 'Bilty No', 'Party Name', 'Bill Date', 'Branch', 'Total Bill Amount', 'Amount Received', 'Pending Baki', 'Payment Date', 'Payment Mode', 'Received By', 'Remark', 'Action'].map((heading) => (
                  <th key={heading} className="px-3 py-3">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan="13" className="px-4 py-8 text-center text-slate-500">Loading...</td></tr>
              ) : filteredRows.length === 0 ? (
                <tr><td colSpan="13" className="px-4 py-8 text-center text-slate-500">No Bill Clear entries found.</td></tr>
              ) : filteredRows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-3 py-3 font-semibold text-blue-700">{row.bill_no}</td>
                  <td className="px-3 py-3">{row.bilty_no || '—'}</td>
                  <td className="px-3 py-3">{row.party_name || '—'}</td>
                  <td className="px-3 py-3">{row.bill_date || '—'}</td>
                  <td className="px-3 py-3">{row.branch_code || row.branch_name || '—'}</td>
                  <td className="px-3 py-3">{money(row.total_bill_amount)}</td>
                  <td className="px-3 py-3 font-bold text-emerald-700">{money(row.amount_received)}</td>
                  <td className="px-3 py-3 text-red-700">{money(row.pending_balance)}</td>
                  <td className="px-3 py-3">{row.payment_date || '—'}</td>
                  <td className="px-3 py-3">{row.payment_mode}</td>
                  <td className="px-3 py-3">{row.received_by || '—'}</td>
                  <td className="px-3 py-3">{row.remark || '—'}</td>
                  <td className="px-3 py-3">
                    <div className="flex gap-2">
                      {(currentUser?.role === 'admin' || currentUser?.role === 'manager' || branchMode) && (
                        <button type="button" onClick={() => openEdit(row)} className="rounded bg-amber-100 px-2 py-1 text-xs font-bold text-amber-800">Edit</button>
                      )}
                      {currentUser?.role === 'admin' && (
                        <button type="button" onClick={() => deleteEntry(row)} className="rounded bg-red-100 px-2 py-1 text-xs font-bold text-red-700">Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={saveEntryEdit} className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-bold text-slate-900">Edit Bill Clear Entry</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700">Payment Date<input type="date" required value={editForm.payment_date} onChange={(event) => setEditForm({ ...editForm, payment_date: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
              <label className="text-sm font-semibold text-slate-700">Payment Mode<select value={editForm.payment_mode} onChange={(event) => setEditForm({ ...editForm, payment_mode: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2">{MODES.map((mode) => <option key={mode}>{mode}</option>)}</select></label>
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">Amount Received<input type="number" min="0.01" step="0.01" required value={editForm.amount_received} onChange={(event) => setEditForm({ ...editForm, amount_received: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">Remark<textarea value={editForm.remark} onChange={(event) => setEditForm({ ...editForm, remark: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">Cancel</button>
              <button type="submit" className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">Confirm</button>
            </div>
          </form>
        </div>
      )}
    </main>
  )
}
