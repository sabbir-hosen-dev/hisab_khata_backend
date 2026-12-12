<<<<<<< HEAD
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
=======
export function computeNextRun(currentDateStr, frequency = 'monthly', customDays = 30) {
  const base = new Date(`${currentDateStr}T00:00:00.000Z`);
  if (Number.isNaN(base.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }

  switch (frequency) {
    case 'daily':
      base.setUTCDate(base.getUTCDate() + 1);
      break;
    case 'weekly':
      base.setUTCDate(base.getUTCDate() + 7);
      break;
    case 'monthly':
      base.setUTCMonth(base.getUTCMonth() + 1);
      break;
    case 'yearly':
      base.setUTCFullYear(base.getUTCFullYear() + 1);
      break;
    case 'custom': {
      const step = Math.max(1, Number(customDays) || 1);
      base.setUTCDate(base.getUTCDate() + step);
      break;
    }
    default:
      base.setUTCMonth(base.getUTCMonth() + 1);
  }

  return base.toISOString().slice(0, 10);
}

export async function processDueRecurringForUser(db, userId) {
  const today = new Date().toISOString().slice(0, 10);
  const dueItems = await db
    .collection('recurring')
    .find({
      userId,
      isActive: true,
      nextRunDate: { $lte: today },
    })
    .toArray();

  let createdCount = 0;

  for (const item of dueItems) {
    let runDate = item.nextRunDate;
    let safety = 0;

    while (runDate <= today && safety < 24) {
      safety += 1;
      const clientRequestId = `recur:${item._id.toString()}:${runDate}`;

      const existingTx = await db.collection('transactions').findOne({
        userId,
        clientRequestId,
      });

      if (!existingTx) {
        const now = new Date();
        await db.collection('transactions').insertOne({
          userId,
          type: item.type, // 'income' | 'expense'
          amount: item.amount,
          category: item.category,
          accountId: item.accountId,
          date: runDate,
          time: '09:00',
          description: item.title || item.category,
          note: item.note || 'স্বয়ংক্রিয় রিকারিং লেনদেন',
          paymentMethod: item.paymentMethod || 'Auto',
          attachmentUrl: '',
          clientRequestId,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        const delta = item.type === 'income' ? item.amount : -item.amount;
        if (item.accountId) {
          await db.collection('accounts').updateOne(
            { _id: item.accountId, userId },
            { $inc: { currentBalance: delta }, $set: { updatedAt: now } }
          );
        }
        createdCount += 1;
      }

      runDate = computeNextRun(runDate, item.frequency, item.customDays);
    }

    await db.collection('recurring').updateOne(
      { _id: item._id },
      { $set: { nextRunDate: runDate, lastRunDate: today, updatedAt: new Date() } }
    );
  }

  return createdCount;
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
}
