// A friendship / friend request between two users is identified by the sorted pair of their ids.
export const pairKey = (a, b) => [String(a), String(b)].sort().join('|')
