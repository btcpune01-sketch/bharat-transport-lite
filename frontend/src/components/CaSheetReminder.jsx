import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api'

function indiaDateTime() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date())
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return {
    date: `${value.year}-${value.month}-${value.day}`,
    month: Number(value.month),
    day: Number(value.day),
    hour: Number(value.hour),
    year: Number(value.year)
  }
}

function previousMonth({ year, month }) {
  const date = new Date(Date.UTC(year, month - 2, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

export default function CaSheetReminder({ enabled }) {
  const navigate = useNavigate()
  const [reminderMonth, setReminderMonth] = useState('')

  const checkReminder = useCallback(async () => {
    if (!enabled) return
    const now = indiaDateTime()
    if (now.day < 5 || (now.day === 5 && now.hour < 10)) return
    const month = previousMonth(now)
    if (localStorage.getItem(`btc-ca-reminder-complete:${month}`)) return
    if (localStorage.getItem(`btc-ca-reminder:${month}:${now.date}`)) return
    try {
      const response = await api.get(`/ca-sheets/${month}`)
      if (Number(response.data?.generated_count) > 0) {
        localStorage.setItem(`btc-ca-reminder-complete:${month}`, 'done')
        return
      }
      localStorage.setItem(`btc-ca-reminder:${month}:${now.date}`, 'shown')
      setReminderMonth(month)
    } catch (error) {
      console.error('Unable to check the monthly CA sheet reminder:', error)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      setReminderMonth('')
      return undefined
    }
    checkReminder()
    const timer = window.setInterval(checkReminder, 60_000)
    window.addEventListener('focus', checkReminder)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', checkReminder)
    }
  }, [checkReminder, enabled])

  if (!reminderMonth) return null

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ca-sheet-reminder-title" className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4">
      <section className="w-full max-w-md rounded-xl bg-white p-6 shadow-2xl">
        <h2 id="ca-sheet-reminder-title" className="text-lg font-bold text-slate-900">CA Bill Sheet Reminder</h2>
        <p className="mt-3 text-sm text-slate-700">Pichhle mahine ki CA wali Bill Sheet banani hai. Kya aap banana chahte ho?</p>
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={() => setReminderMonth('')} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">BAAD ME</button>
          <button type="button" onClick={() => { const month = reminderMonth; setReminderMonth(''); navigate(`/ca-bills?month=${month}`) }} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-800">HAAN, SHEET BANAO</button>
        </div>
      </section>
    </div>
  )
}
