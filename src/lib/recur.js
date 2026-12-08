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
}
