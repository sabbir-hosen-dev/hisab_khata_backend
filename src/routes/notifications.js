<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { notify } from '../lib/activity.js'
import { dateStr, idStr, pageQuery } from '../lib/schemas.js'
import { pageParams } from '../lib/util.js'
import { mergeSettings } from '../lib/settings.js'

const r = Router()
r.get('/', validate({ query: z.object({ unread: z.enum(['true', 'false']).optional(), ...pageQuery }) }), wrap(async (req, res) => {
  const m = { userId: req.user.uid, ...(req.query.unread === 'true' ? { read: false } : {}) }
  const { limit, skip } = pageParams(req.query)
  const [items, total, unread] = await Promise.all([col('notifications').find(m).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(), col('notifications').countDocuments(m), col('notifications').countDocuments({ userId: req.user.uid, read: false })])
  res.json({ items, total, unread })
}))
r.post('/read-all', wrap(async (req, res) => { await col('notifications').updateMany({ userId: req.user.uid, read: false }, { $set: { read: true } }); res.json({ ok: true }) }))
// Reminder route is declared before '/:id/...' so it is never shadowed.
const TITLE = { debt: 'ঋণ পরিশোধের রিমাইন্ডার', receivable: 'পাওনা টাকার রিমাইন্ডার', bill: 'বিল পরিশোধের রিমাইন্ডার', dailyExpense: 'আজকের খরচ লিখুন', budget: 'বাজেট পর্যালোচনা', groupSettlement: 'গ্রুপ Settlement রিমাইন্ডার', kitabEntry: 'হিসাব কিতাবে এন্ট্রি দিন', backup: 'ব্যাকআপ নিন' }
const LINK = { debt: '/personal?tab=debts', receivable: '/personal?tab=debts', bill: '/personal?tab=plan', dailyExpense: '/personal', budget: '/personal?tab=plan', groupSettlement: '/groups', kitabEntry: '/kitab', backup: '/settings?section=data' }
const NTYPE = { kitabEntry: 'kitab_reminder', backup: 'backup', debt: 'debt_reminder', receivable: 'debt_reminder', groupSettlement: 'group_settlement', budget: 'budget_warning' }
r.post('/reminder', validate({ body: z.object({ reminderId: idStr, date: dateStr }) }), wrap(async (req, res) => {
  const s = mergeSettings(await col('settings').findOne({ _id: req.user.uid }))
  const rem = s.reminders.find((x) => x.id === req.body.reminderId && x.enabled)
  if (!rem) throw notFound('রিমাইন্ডার পাওয়া যায়নি।')
  await notify(req.user.uid, { type: NTYPE[rem.type] || 'reminder', key: `RM-${req.user.uid}-${rem.id}-${req.body.date}`, title: TITLE[rem.type], message: rem.label || TITLE[rem.type], link: LINK[rem.type] })
  res.json({ ok: true })
}))
r.post('/:id/read', wrap(async (req, res) => { await col('notifications').updateOne({ _id: req.params.id, userId: req.user.uid }, { $set: { read: true } }); res.json({ ok: true }) }))
r.delete('/:id', wrap(async (req, res) => { await col('notifications').deleteOne({ _id: req.params.id, userId: req.user.uid }); res.json({ ok: true }) }))
export default r
=======
import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { toObjectId } from '../middleware/validate.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const [items, unreadCount] = await Promise.all([
      db.collection('notifications').find({ userId: uid }).sort({ createdAt: -1 }).limit(50).toArray(),
      db.collection('notifications').countDocuments({ userId: uid, isRead: false }),
    ]);
    res.json({ ok: true, unreadCount, notifications: items });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/read', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'নোটিফিকেশন ID');
    await db
      .collection('notifications')
      .updateOne({ _id, userId: req.user.uid }, { $set: { isRead: true } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/read-all', async (req, res, next) => {
  try {
    const db = getDb();
    await db
      .collection('notifications')
      .updateMany({ userId: req.user.uid, isRead: false }, { $set: { isRead: true } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'নোটিফিকেশন ID');
    await db.collection('notifications').deleteOne({ _id, userId: req.user.uid });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
