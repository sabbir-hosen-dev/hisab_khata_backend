import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../lib/activity.js';

const router = Router();

router.post('/sync', requireAuth, async (req, res, next) => {
  try {
    const db = getDb();
    const { uid, email, name, picture, emailVerified } = req.user;
    const now = new Date();

    const updateFields = {
      email: email || '',
      emailLower: email ? email.toLowerCase() : undefined,
      emailVerified: Boolean(emailVerified),
      lastLoginAt: now,
      updatedAt: now,
    };

    if (name) updateFields.name = name;
    if (picture) updateFields.photoURL = picture;

    await db.collection('users').updateOne(
      { uid },
      { $set: updateFields }
    );

    const user = await db.collection('users').findOne({ uid }, { projection: { _id: 0 } });

    await logActivity({
      userId: uid,
      category: 'security',
      action: 'login_sync',
      title: 'অ্যাকাউন্ট সিঙ্ক ও লগইন',
    });

    res.json({ ok: true, user });
  } catch (err) {
    next(err);
  }
});

export default router;
