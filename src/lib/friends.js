<<<<<<< HEAD
// A friendship / friend request between two users is identified by the sorted pair of their ids.
export const pairKey = (a, b) => [String(a), String(b)].sort().join('|')
=======
import { escapeRegex } from '../middleware/validate.js';

export async function findUserByIdentifier(db, identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) return null;

  if (raw.includes('@')) {
    return db.collection('users').findOne({ emailLower: raw.toLowerCase() });
  }

  const byUid = await db.collection('users').findOne({ uid: raw });
  if (byUid) return byUid;

  const digits = raw.replace(/\s+/g, '');
  return db.collection('users').findOne({
    $or: [
      { phone: digits },
      { name: { $regex: `^${escapeRegex(raw)}$`, $options: 'i' } },
    ],
  });
}

export async function listFriendUids(db, uid) {
  const accepted = await db
    .collection('friendRequests')
    .find({
      status: 'accepted',
      $or: [{ fromUid: uid }, { toUid: uid }],
    })
    .toArray();

  const friendUids = new Set();
  for (const row of accepted) {
    if (row.fromUid === uid) friendUids.add(row.toUid);
    if (row.toUid === uid) friendUids.add(row.fromUid);
  }
  return Array.from(friendUids);
}

export function buildPairKey(uidA, uidB) {
  return [String(uidA), String(uidB)].sort().join('::');
}

export async function findPairGroup(db, uidA, uidB) {
  const pairKey = buildPairKey(uidA, uidB);
  return db.collection('groups').findOne({ pairKey, deletedAt: null });
}
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
