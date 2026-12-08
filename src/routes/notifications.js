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
