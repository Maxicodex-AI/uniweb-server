// utils/liveSweeper.js
// Ends live classes that have used up their time (free plan: 45 minutes).
const Live = require('../models/Live');

async function endExpiredLives(io) {
  const now = new Date();
  const expired = await Live.find({ isActive: true, endsAt: { $lte: now } }).select('_id');
  if (!expired.length) return;

  const ids = expired.map((l) => l._id);
  await Live.updateMany(
    { _id: { $in: ids } },
    { status: 'ended', isActive: false, endedAt: now }
  );

  ids.forEach((id) => io.emit('liveEnded', { _id: String(id) }));
}

module.exports = { endExpiredLives };