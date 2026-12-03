// Private space (incognito equivalent): its session is non-persistent and nothing about it reaches disk.
const PRIVATE_COLOR = "#4c1d95";
const privateIds = new Set();   // ids of the private spaces alive in this run (never saved)
const isPrivateSpace = id => privateIds.has(id);
const markPrivate = id => privateIds.add(id);
const unmarkPrivate = id => privateIds.delete(id);
// No "persist:" prefix = in-memory session, gone when the app quits.
const privatePartition = id => `private-${id}`;
const persistable = spaces => spaces.filter(e => !e.private);   // what state.json may contain
module.exports = { PRIVATE_COLOR, isPrivateSpace, markPrivate, unmarkPrivate, privatePartition, persistable };
