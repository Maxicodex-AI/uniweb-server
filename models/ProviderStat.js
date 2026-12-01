// models/ProviderStat.js
// Simple daily counts for each provider's listing: how many students saw it,
// tapped Call, or tapped Directions. Counts only: no student is identified.
const mongoose = require('mongoose');

const providerStatSchema = new mongoose.Schema(
  {
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'Provider', required: true },
    day: { type: String, required: true }, // 'YYYY-MM-DD' in Africa/Lagos
    views: { type: Number, default: 0 },
    calls: { type: Number, default: 0 },
    directions: { type: Number, default: 0 },
  },
  { timestamps: false }
);

providerStatSchema.index({ provider: 1, day: 1 }, { unique: true });

module.exports = mongoose.model('ProviderStat', providerStatSchema);