<<<<<<< HEAD
import { col } from '../config/db.js'
import { newId } from './util.js'

export async function logActivity(userId, type, summary, extra = {}) {
  try { await col('activities').insertOne({ _id: newId('ACT'), userId, type, summary, ...extra, at: new Date() }) } catch { /* audit logging must not break the request */ }
}
// notification type -> preference flag in settings.notifications
const FLAG = { budget_warning: 'budget', savings_goal: 'savings', debt_reminder: 'debt', group_invite: 'groupInvites', friend_request: 'groupInvites', join_request: 'group', group_activity: 'group', group_settlement: 'groupSettlement', member_joined: 'group', kitab_reminder: 'kitab', backup: 'backup', reminder: 'personal', security: 'personal' }

// Creates (or dedupes by `key`) an in-app notification, respecting the recipient's saved preferences.
export async function notify(userId, { type, title, message, link = '', groupId = '', key }) {
  try {
    const s = (await col('settings').findOne({ _id: userId }, { projection: { notifications: 1 } }))?.notifications || {}
    if (s.enabled === false || s[FLAG[type] || 'personal'] === false) return
    const doc = { userId, type, title, message, link, groupId, read: false, createdAt: new Date() }
    if (key) await col('notifications').updateOne({ _id: `N-${key}` }, { $setOnInsert: doc }, { upsert: true })
    else await col('notifications').insertOne({ _id: newId('NTF'), ...doc })
  } catch { /* best effort */ }
}
export const notifyMany = (userIds, payload) => Promise.all([...new Set(userIds)].map((u) => notify(u, payload)))
=======
import { getDb } from '../config/db.js';

export async function logActivity({
  userId,
  category = 'general',
  action,
  title,
  details = '',
  metadata = {},
}) {
  if (!userId || !action) return;
  try {
    const db = getDb();
    await db.collection('activity').insertOne({
      userId,
      category,
      action,
      title: title || action,
      details,
      metadata,
      createdAt: new Date(),
    });
  } catch (err) {
    console.warn('[Activity Log Warning]', err.message);
  }
}

export async function pushNotification({
  userId,
  type = 'info',
  title,
  message,
  link = '',
  metadata = {},
}) {
  if (!userId || !title) return;
  try {
    const db = getDb();
    await db.collection('notifications').insertOne({
      userId,
      type,
      title,
      message: message || '',
      link,
      metadata,
      isRead: false,
      createdAt: new Date(),
    });
  } catch (err) {
    console.warn('[Notification Warning]', err.message);
  }
}
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
