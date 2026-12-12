<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { firebaseAuth } from '../config/firebase.js'
import { wrap, ApiError } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { DEFAULT_SETTINGS, mergeSettings, settingsPatchSchema } from '../lib/settings.js'
import { clean, escapeRegex, flatten, pageParams } from '../lib/util.js'
import { logActivity, notify } from '../lib/activity.js'
import { ensureDefaultAccount } from '../lib/personal.js'
import { RANGE_QUERY, httpsUrl, text } from '../lib/schemas.js'

const r = Router()
const USER_COLLECTIONS = ['accounts', 'transactions', 'categories', 'debts', 'debtPayments', 'budgets', 'goals', 'recurring', 'kitabLedgers', 'kitabTransactions', 'notifications', 'activities', 'sessions', 'feedback', 'groupJoinRequests']

// Bootstrap: creates the profile on first sign-in. Identity comes from the verified token only.
r.get('/', wrap(async (req, res) => {
  const { uid, email, name, picture } = req.user
  const now = new Date()
  const user = await col('users').findOneAndUpdate(
    { _id: uid },
    { $setOnInsert: { fullName: name || (email ? email.split('@')[0] : 'ব্যবহারকারী'), photoURL: picture || '', phone: '', createdAt: now }, $set: { email, lastLoginAt: now } },
    { upsert: true, returnDocument: 'after' },
  )
  await ensureDefaultAccount(uid)
  const s = await col('settings').findOne({ _id: uid })
  res.json({ user: { ...user, emailVerified: req.user.emailVerified, provider: req.user.provider }, settings: mergeSettings(s), recent: s?._recent || [] })
}))

r.patch('/', validate({ body: z.object({ fullName: text(80).min(2, 'নাম কমপক্ষে ২ অক্ষর').optional(), phone: text(20).regex(/^[0-9+\-\s]*$/, 'ফোন নম্বর সঠিক নয়').optional(), photoURL: httpsUrl.optional() }).strict() }), wrap(async (req, res) => {
  const user = await col('users').findOneAndUpdate({ _id: req.user.uid }, { $set: clean({ ...req.body, updatedAt: new Date() }) }, { returnDocument: 'after' })
  await logActivity(req.user.uid, 'profile', 'প্রোফাইল আপডেট হয়েছে', { keys: Object.keys(req.body) })
  res.json({ user })
}))

r.get('/settings', wrap(async (req, res) => {
  const s = await col('settings').findOne({ _id: req.user.uid })
  res.json({ settings: mergeSettings(s), recent: s?._recent || [] })
}))
r.put('/settings', validate({ body: settingsPatchSchema }), wrap(async (req, res) => {
  const flat = flatten(req.body)
  const keys = Object.keys(flat)
  if (!keys.length) throw new ApiError(400, 'NO_CHANGE', 'কোনো তথ্য পরিবর্তন করা হয়নি।')
  const at = new Date()
  const s = await col('settings').findOneAndUpdate(
    { _id: req.user.uid },
    { $set: { ...flat, updatedAt: at }, $push: { _recent: { $each: keys.map((k) => ({ key: k, at })), $slice: -12 } } },
    { upsert: true, returnDocument: 'after' },
  )
  await logActivity(req.user.uid, 'settings', 'সেটিংস পরিবর্তন হয়েছে', { keys })
  res.json({ settings: mergeSettings(s), recent: s._recent || [] })
}))
// Reset one section (?section=appearance) or everything (?section=all) to defaults.
r.delete('/settings', validate({ query: z.object({ section: z.enum(['all', ...Object.keys(DEFAULT_SETTINGS)]) }) }), wrap(async (req, res) => {
  const { section } = req.query
  if (section === 'all') await col('settings').deleteOne({ _id: req.user.uid })
  else await col('settings').updateOne({ _id: req.user.uid }, { $unset: { [section]: '' } })
  await logActivity(req.user.uid, 'settings', section === 'all' ? 'সব সেটিংস রিসেট হয়েছে' : `${section} সেটিংস রিসেট হয়েছে`)
  const s = await col('settings').findOne({ _id: req.user.uid })
  res.json({ settings: mergeSettings(s), recent: s?._recent || [] })
}))

// Device/session heartbeat (one record per browser). Never stores tokens.
r.post('/session', validate({ body: z.object({ deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), label: text(200).optional(), platform: text(60).optional() }) }), wrap(async (req, res) => {
  const now = new Date()
  const prev = await col('sessions').findOneAndUpdate({ userId: req.user.uid, deviceId: req.body.deviceId }, { $set: { label: req.body.label || '', platform: req.body.platform || '', lastSeenAt: now, ip: req.ip }, $setOnInsert: { firstSeenAt: now } }, { upsert: true, returnDocument: 'before' })
  if (!prev || now - new Date(prev.lastSeenAt) > 6 * 3600 * 1000) await logActivity(req.user.uid, 'login', 'লগইন / সেশন শুরু', { device: req.body.label || '', ip: req.ip })
  res.json({ ok: true })
}))
r.get('/sessions', wrap(async (req, res) => res.json({ items: await col('sessions').find({ userId: req.user.uid }).sort({ lastSeenAt: -1 }).limit(20).toArray() })))
r.delete('/sessions/:deviceId', wrap(async (req, res) => { await col('sessions').deleteOne({ userId: req.user.uid, deviceId: req.params.deviceId }); res.json({ ok: true }) }))
// Revokes ALL refresh tokens (every device must sign in again, including this one).
r.post('/revoke-sessions', wrap(async (req, res) => {
  await firebaseAuth().revokeRefreshTokens(req.user.uid)
  await col('sessions').deleteMany({ userId: req.user.uid })
  await logActivity(req.user.uid, 'security', 'সব ডিভাইস থেকে লগআউট করা হয়েছে')
  await notify(req.user.uid, { type: 'security', title: 'নিরাপত্তা', message: 'সব ডিভাইস থেকে সাইন আউট করা হয়েছে।' })
  res.json({ ok: true })
}))

r.get('/activity', validate({ query: z.object({ ...RANGE_QUERY, q: text(60).optional(), type: z.enum(['profile', 'settings', 'login', 'backup', 'export', 'security']).optional(), page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }) }), wrap(async (req, res) => {
  const { from, to, q, type } = req.query
  const m = { userId: req.user.uid }
  if (type) m.type = type
  if (from || to) m.at = { ...(from ? { $gte: new Date(`${from}T00:00:00`) } : {}), ...(to ? { $lte: new Date(`${to}T23:59:59`) } : {}) }
  if (q) m.summary = new RegExp(escapeRegex(q), 'i')
  const { limit, skip } = pageParams(req.query)
  const [items, total] = await Promise.all([col('activities').find(m).sort({ at: -1 }).skip(skip).limit(limit).toArray(), col('activities').countDocuments(m)])
  res.json({ items, total })
}))

r.get('/storage', wrap(async (req, res) => {
  const userId = req.user.uid
  const names = ['transactions', 'accounts', 'debts', 'budgets', 'goals', 'recurring', 'kitabLedgers', 'kitabTransactions', 'categories']
  const counts = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await col(n).countDocuments({ userId })])))
  counts.groups = await col('groupMembers').countDocuments({ userId, status: 'active' })
  const s = await col('settings').findOne({ _id: userId }, { projection: { backup: 1 } })
  res.json({ counts, backup: s?.backup || DEFAULT_SETTINGS.backup })
}))

r.post('/feedback', validate({ body: z.object({ type: z.enum(['feedback', 'problem']), message: text(2000).min(5, 'কমপক্ষে ৫ অক্ষর লিখুন'), page: text(100).optional() }) }), wrap(async (req, res) => {
  await col('feedback').insertOne({ userId: req.user.uid, email: req.user.email, ...req.body, createdAt: new Date() })
  res.status(201).json({ ok: true })
}))

// Account deletion: needs a recent sign-in (re-authentication) and an explicit confirmation word.
r.delete('/', validate({ body: z.object({ confirm: z.literal('DELETE') }) }), wrap(async (req, res) => {
  const uid = req.user.uid
  if (!req.user.authTime || Date.now() / 1000 - req.user.authTime > 300) throw new ApiError(403, 'REAUTH_REQUIRED', 'নিরাপত্তার জন্য আবার পাসওয়ার্ড দিয়ে লগইন নিশ্চিত করুন।')
  const mems = await col('groupMembers').find({ userId: uid, status: 'active' }).toArray()
  for (const m of mems) {
    if (m.role === 'owner' && (await col('groupMembers').countDocuments({ groupId: m.groupId, status: 'active', userId: { $ne: uid } })) > 0) throw new ApiError(409, 'OWNER_BLOCK', 'আপনি কোনো গ্রুপের Owner। আগে মালিকানা হস্তান্তর করুন বা গ্রুপ আর্কাইভ করুন।')
  }
  for (const m of mems) {
    await col('groupMembers').updateOne({ _id: m._id }, { $set: { status: 'left', leftAt: new Date() } })
    if (m.role === 'owner') await col('groups').updateOne({ _id: m.groupId }, { $set: { status: 'archived', updatedAt: new Date() } })
  }
  for (const c of USER_COLLECTIONS) await col(c).deleteMany({ userId: uid })
  await col('friendRequests').deleteMany({ $or: [{ fromId: uid }, { toId: uid }] })
  await col('friendships').updateMany({ userIds: uid, status: 'active' }, { $set: { status: 'removed', removedAt: new Date(), removedBy: uid } })
  await col('settings').deleteOne({ _id: uid })
  await col('users').deleteOne({ _id: uid })
  try { await firebaseAuth().deleteUser(uid) } catch { /* already removed */ }
  res.json({ ok: true })
}))
export default r
=======
import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { cleanString } from '../middleware/validate.js';
import { buildDefaultSettings, mergeSettings } from '../lib/settings.js';
import { logActivity } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

const hashPin = (pin) =>
  crypto.createHash('sha256').update(`hisab_khata_pin:${String(pin)}`).digest('hex');

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const user = await db.collection('users').findOne({ uid: req.user.uid }, { projection: { _id: 0 } });
    if (!user) {
      return res.status(404).json({ ok: false, message: 'ব্যবহারকারী পাওয়া যায়নি।' });
    }
    const settings = mergeSettings(user.settings);
    if (settings.security) {
      settings.security.hasPin = Boolean(settings.security.pinHash);
      delete settings.security.pinHash;
    }
    res.json({ ok: true, user: { ...user, settings } });
  } catch (err) {
    next(err);
  }
});

router.patch('/', async (req, res, next) => {
  try {
    const db = getDb();
    const updates = { updatedAt: new Date() };

    if (req.body.name !== undefined) {
      const name = cleanString(req.body.name, 100);
      if (!name) return res.status(400).json({ ok: false, message: 'নাম খালি রাখা যাবে না।' });
      updates.name = name;
    }
    if (req.body.phone !== undefined) {
      updates.phone = cleanString(req.body.phone, 30);
    }
    if (req.body.photoURL !== undefined) {
      updates.photoURL = cleanString(req.body.photoURL, 1000);
    }
    if (req.body.bio !== undefined) {
      updates.bio = cleanString(req.body.bio, 300);
    }

    await db.collection('users').updateOne({ uid: req.user.uid }, { $set: updates });
    const user = await db.collection('users').findOne({ uid: req.user.uid }, { projection: { _id: 0 } });

    await logActivity({
      userId: req.user.uid,
      category: 'profile',
      action: 'profile_updated',
      title: 'প্রোফাইল তথ্য আপডেট করা হয়েছে',
    });

    res.json({ ok: true, user });
  } catch (err) {
    next(err);
  }
});

router.get('/settings', async (req, res, next) => {
  try {
    const db = getDb();
    const user = await db.collection('users').findOne({ uid: req.user.uid });
    const settings = mergeSettings(user?.settings);
    settings.security.hasPin = Boolean(settings.security.pinHash);
    delete settings.security.pinHash;
    res.json({ ok: true, settings });
  } catch (err) {
    next(err);
  }
});

router.patch('/settings', async (req, res, next) => {
  try {
    const db = getDb();
    const user = await db.collection('users').findOne({ uid: req.user.uid });
    const patch = { ...(req.body || {}) };

    if (patch.security && patch.security.pin !== undefined) {
      const rawPin = String(patch.security.pin || '').trim();
      if (rawPin) {
        if (!/^\d{4,6}$/.test(rawPin)) {
          return res.status(400).json({ ok: false, message: 'পিন অবশ্যই ৪ থেকে ৬ সংখ্যার হতে হবে।' });
        }
        patch.security.pinHash = hashPin(rawPin);
        patch.security.appLockEnabled = true;
      } else {
        patch.security.pinHash = '';
        patch.security.appLockEnabled = false;
      }
      delete patch.security.pin;
    }

    const merged = mergeSettings(user?.settings, patch);
    merged.sync.lastSyncAt = new Date().toISOString();

    await db.collection('users').updateOne(
      { uid: req.user.uid },
      { $set: { settings: merged, updatedAt: new Date() } }
    );

    await logActivity({
      userId: req.user.uid,
      category: 'settings',
      action: 'settings_updated',
      title: 'অ্যাপ সেটিংস আপডেট করা হয়েছে',
    });

    const safeSettings = structuredClone(merged);
    safeSettings.security.hasPin = Boolean(safeSettings.security.pinHash);
    delete safeSettings.security.pinHash;

    res.json({ ok: true, settings: safeSettings });
  } catch (err) {
    next(err);
  }
});

router.post('/verify-pin', async (req, res, next) => {
  try {
    const db = getDb();
    const user = await db.collection('users').findOne({ uid: req.user.uid });
    const storedHash = user?.settings?.security?.pinHash || '';
    if (!storedHash) {
      return res.json({ ok: true, valid: true });
    }
    const valid = hashPin(req.body?.pin || '') === storedHash;
    res.json({ ok: true, valid });
  } catch (err) {
    next(err);
  }
});

router.post('/settings/reset', async (req, res, next) => {
  try {
    const db = getDb();
    const defaults = buildDefaultSettings();
    await db.collection('users').updateOne(
      { uid: req.user.uid },
      { $set: { settings: defaults, updatedAt: new Date() } }
    );
    await logActivity({
      userId: req.user.uid,
      category: 'settings',
      action: 'settings_reset',
      title: 'সব সেটিংস ডিফল্ট অবস্থায় ফেরানো হয়েছে',
    });
    res.json({ ok: true, settings: defaults });
  } catch (err) {
    next(err);
  }
});

router.get('/activity', async (req, res, next) => {
  try {
    const db = getDb();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const query = { userId: req.user.uid };
    if (req.query.category) query.category = String(req.query.category);

    const items = await db
      .collection('activity')
      .find(query)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    res.json({ ok: true, items });
  } catch (err) {
    next(err);
  }
});

router.get('/backup', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;

    const [
      user,
      accounts,
      transactions,
      debts,
      kitabLedgers,
      kitabTransactions,
      budgets,
      savingsGoals,
      recurring,
      customValues,
    ] = await Promise.all([
      db.collection('users').findOne({ uid }, { projection: { _id: 0 } }),
      db.collection('accounts').find({ userId: uid }).toArray(),
      db.collection('transactions').find({ userId: uid, deletedAt: null }).toArray(),
      db.collection('debts').find({ userId: uid }).toArray(),
      db.collection('hisabKitabLedgers').find({ userId: uid }).toArray(),
      db.collection('hisabKitabTransactions').find({ userId: uid }).toArray(),
      db.collection('budgets').find({ userId: uid }).toArray(),
      db.collection('savingsGoals').find({ userId: uid }).toArray(),
      db.collection('recurring').find({ userId: uid }).toArray(),
      db.collection('customValues').find({ userId: uid }).toArray(),
    ]);

    await logActivity({
      userId: uid,
      category: 'backup',
      action: 'backup_exported',
      title: 'সম্পূর্ণ ডেটা ব্যাকআপ নেওয়া হয়েছে',
    });

    res.json({
      ok: true,
      backup: {
        app: 'Hisab Khata',
        version: '1.0',
        exportedAt: new Date().toISOString(),
        uid,
        data: {
          user,
          accounts,
          transactions,
          debts,
          kitabLedgers,
          kitabTransactions,
          budgets,
          savingsGoals,
          recurring,
          customValues,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;

    await Promise.all([
      db.collection('accounts').deleteMany({ userId: uid }),
      db.collection('transactions').deleteMany({ userId: uid }),
      db.collection('debts').deleteMany({ userId: uid }),
      db.collection('hisabKitabLedgers').deleteMany({ userId: uid }),
      db.collection('hisabKitabTransactions').deleteMany({ userId: uid }),
      db.collection('budgets').deleteMany({ userId: uid }),
      db.collection('savingsGoals').deleteMany({ userId: uid }),
      db.collection('recurring').deleteMany({ userId: uid }),
      db.collection('customValues').deleteMany({ userId: uid }),
      db.collection('notifications').deleteMany({ userId: uid }),
      db.collection('activity').deleteMany({ userId: uid }),
      db.collection('users').deleteOne({ uid }),
    ]);

    res.json({ ok: true, message: 'ব্যবহারকারীর সব ব্যক্তিগত তথ্য মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

export default router;
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
