import { verifyIdToken } from '../config/firebase.js';
import { getDb } from '../config/db.js';
import { buildDefaultSettings } from '../lib/settings.js';

export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        ok: false,
        message: 'অনুমতি নেই। অনুগ্রহ করে আবার লগইন করুন।',
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({
        ok: false,
        message: 'টোকেন পাওয়া যায়নি।',
      });
    }

    const decoded = await verifyIdToken(token);
    req.user = decoded;

    // Ensure user document exists in MongoDB on authenticated access
    const db = getDb();
    const now = new Date();
    const existing = await db.collection('users').findOne({ uid: decoded.uid });

    if (!existing) {
      const emailLower = (decoded.email || '').trim().toLowerCase();
      await db.collection('users').insertOne({
        uid: decoded.uid,
        email: decoded.email || '',
        emailLower: emailLower || undefined,
        name: decoded.name || (decoded.email ? decoded.email.split('@')[0] : 'ব্যবহারকারী'),
        phone: '',
        photoURL: decoded.picture || '',
        emailVerified: Boolean(decoded.emailVerified),
        settings: buildDefaultSettings(),
        createdAt: now,
        updatedAt: now,
      });

      // Create default Cash account for fresh user
      await db.collection('accounts').insertOne({
        userId: decoded.uid,
        name: 'ক্যাশ (Cash)',
        type: 'cash',
        openingBalance: 0,
        currentBalance: 0,
        currency: 'BDT',
        icon: 'wallet',
        color: '#16a34a',
        isDefault: true,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      });
    }

    next();
  } catch (err) {
    const status = err.statusCode || 401;
    return res.status(status).json({
      ok: false,
      message: 'সেশন মেয়াদোত্তীর্ণ বা অবৈধ টোকেন। আবার লগইন করুন।',
    });
  }
}
