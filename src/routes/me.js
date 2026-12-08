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
