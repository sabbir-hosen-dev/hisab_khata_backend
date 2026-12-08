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
