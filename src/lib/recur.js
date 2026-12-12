const pad = (n) => String(n).padStart(2, '0')
const ds = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const pd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
// Next due date. Monthly/yearly keep the original day-of-month (anchor); 31st -> last day of shorter months.
export function nextDue(dateStr, freq, anchorDay, intervalDays = 1) {
  const d = pd(dateStr)
  if (freq === 'daily') { d.setDate(d.getDate() + 1); return ds(d) }
  if (freq === 'weekly') { d.setDate(d.getDate() + 7); return ds(d) }
  if (freq === 'custom') { d.setDate(d.getDate() + Math.max(1, intervalDays)); return ds(d) }
  const y = freq === 'yearly' ? d.getFullYear() + 1 : d.getFullYear()
  const m = freq === 'yearly' ? d.getMonth() : d.getMonth() + 1
  const first = new Date(y, m, 1)
  const dim = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return ds(new Date(first.getFullYear(), first.getMonth(), Math.min(anchorDay || d.getDate(), dim)))
}
