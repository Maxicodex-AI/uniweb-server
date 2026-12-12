const mongoose = require('mongoose');

const liveSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
    },

    // Single level — applies to all targets
    level: {
      type: String,
      required: true,
    },

    // Multiple faculty/department targets
    // e.g. [{ faculty: "Engineering", department: "Computer Science" }]
    targets: [
      {
        faculty: { type: String, required: true },
        department: { type: String, required: true },
      }
    ],

    // Keep single faculty/department for backward compatibility
    faculty: String,
    department: String,

    host: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // The host's own role, faculty and department. A class belongs to the
    // host's department, even when other departments attend. This decides
    // which admins may end it. (A super admin has no faculty or department.)
    hostRole: String,
    hostFaculty: String,
    hostDepartment: String,

    // Lecturer tagged by a student host. Can join and end the class.
    invitedLecturer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    isActive: {
      type: Boolean,
      default: false,
    },

    scheduledAt: {
      type: Date,
    },

    // Hard stop for the free plan (see MAX_LIVE_MINUTES in utils/liveAccess.js)
    endsAt: {
      type: Date,
    },

    endedAt: {
      type: Date,
    },

    status: {
      type: String,
      enum: ['scheduled', 'live', 'ended'],
      default: 'scheduled',
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Live', liveSchema);