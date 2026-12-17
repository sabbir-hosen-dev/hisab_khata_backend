// Builds the race-safe upsert for the MongoDB user profile. _id IS the Firebase UID (unique by construction).
// Identity (uid/email) comes only from the verified token; `fullName` is the user's own validated profile input.
export const DEFAULT_NAME = 'ব্যবহারকারী'
export function buildUserUpsert({ uid, email, name, picture }, fullName, now = new Date()) {
  const insert = { photoURL: picture || '', phone: '', createdAt: now }
  const set = { email, lastLoginAt: now }
  if (fullName) { set.fullName = fullName; set.updatedAt = now }
  else { insert.fullName = name || (email ? email.split('@')[0] : DEFAULT_NAME); insert.updatedAt = now }
  return { filter: { _id: uid }, update: { $setOnInsert: insert, $set: set } }
}
