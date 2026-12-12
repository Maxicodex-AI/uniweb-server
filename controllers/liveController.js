const Live = require('../models/Live');
const {
  MAX_LIVE_MINUTES,
  canTarget,
  canViewLive,
  canEndLive,
  isExpired,
  visibilityFilter,
} = require('../utils/liveAccess');

// A class is "busy" when a live session is already running for the same
// department at the same level (and has not run out of time).
async function findConflict(targets, level) {
  const now = new Date();
  for (const target of targets) {
    const busy = await Live.findOne({
      isActive: true,
      level,
      $or: [{ endsAt: { $gt: now } }, { endsAt: { $exists: false } }],
      targets: { $elemMatch: { faculty: target.faculty, department: target.department } },
    }).populate('host', 'name');

    if (busy) {
      return `A live session is already running for ${target.department} (${target.faculty}) at ${level}` +
        (busy.host?.name ? `, hosted by ${busy.host.name}` : '');
    }
  }
  return null;
}

// Tells the targeted students, with a link that opens the class directly.
// A failure here must never undo a class that has already started.
async function notifyAudience(live, user) {
  try {
    const { notifyStudents } = require('../utils/notificationHelper');
    for (const target of live.targets) {
      await notifyStudents(
        { faculty: target.faculty, department: target.department, level: live.level },
        {
          type: 'live_started',
          title: '📡 Live Class Started',
          message: `${user.name} started a live session: "${live.title}"`,
          link: `/live/video?liveId=${live._id}`,
          data: { liveId: live._id },
        }
      );
    }
  } catch (err) {
    console.error('Live notification failed:', err.message);
  }
}

// =========================
// START LIVE
// =========================

exports.startLive = async (req, res) => {
  try {
    const user = req.user;
    const io = req.app.get('io');

    const isStudentHost = user.role === 'student' && user.canHostLive === true;
    const canStart =
      ['lecturer', 'admin', 'faculty_admin', 'department_admin'].includes(user.role) ||
      isStudentHost;

    if (!canStart) {
      return res.status(403).json({
        message: "You don't have permission to start a live session",
      });
    }

    const title = (req.body.title || '').trim();
    if (!title) {
      return res.status(400).json({ message: 'Please provide a title' });
    }

    // Students can only host for their own class. Everyone else chooses.
    let level;
    let targets;
    if (isStudentHost) {
      level = user.level;
      targets = [{ faculty: user.faculty, department: user.department }];
    } else {
      level = req.body.level;
      targets = req.body.targets;
      if (!level || !Array.isArray(targets) || targets.length === 0) {
        return res.status(400).json({
          message: 'Please provide title, level and at least one faculty/department target',
        });
      }
      const outOfScope = targets.find((t) => !t?.faculty || !t?.department || !canTarget(user, t));
      if (outOfScope) {
        return res.status(403).json({
          message: 'You can only start a live session for classes in your own area',
        });
      }
    }

    const conflict = await findConflict(targets, level);
    if (conflict) {
      return res.status(400).json({ message: conflict });
    }

    // Student host tags a lecturer, who gets an email with the link
    let invitedLecturer = null;
    if (isStudentHost && req.body.lecturerEmail) {
      const User = require('../models/user');
      invitedLecturer = await User.findOne({ email: req.body.lecturerEmail, role: 'lecturer' });
    }

    const live = await Live.create({
      title,
      level,
      targets,
      faculty: targets[0].faculty,
      department: targets[0].department,
      host: user._id,
      hostRole: user.role,
      hostFaculty: user.faculty,
      hostDepartment: user.department,
      invitedLecturer: invitedLecturer ? invitedLecturer._id : null,
      status: 'live',
      isActive: true,
      endsAt: new Date(Date.now() + MAX_LIVE_MINUTES * 60 * 1000),
    });

    const populated = await live.populate('host', 'name role');

    if (isStudentHost && req.body.lecturerEmail) {
      try {
        const { sendLiveInvite } = require('../utils/emailHelper');
        await sendLiveInvite({
          lecturerEmail: req.body.lecturerEmail,
          lecturerName: invitedLecturer ? invitedLecturer.name : null,
          studentName: user.name,
          liveTitle: title,
          liveId: live._id,
        });
      } catch (err) {
        console.error('Live invite email failed:', err.message);
      }
    }

    // Only a nudge to reload: each person's list is filtered by the server
    io.emit('liveStarted', { _id: String(live._id) });
    await notifyAudience(live, user);

    res.json(populated);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
};


// =========================
// GET LIVE
// =========================

exports.getLive = async (req, res) => {
  try {
    const live = await Live.find(visibilityFilter(req.user))
      .populate('host', 'name role')
      .sort({ createdAt: -1 });

    // canEnd lets the page show the End button only to people who may use it
    res.json(live.map((l) => ({ ...l.toObject(), canEnd: canEndLive(req.user, l) })));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
};


// =========================
// END LIVE
// =========================

exports.endLive = async (req, res) => {
  try {
    const io = req.app.get('io');
    const user = req.user;

    const live = await Live.findById(req.params.id);

    if (!live) {
      return res.status(404).json({ message: 'Live not found' });
    }

    if (!canEndLive(user, live)) {
      return res.status(403).json({
        message: 'You are not allowed to end this live session',
      });
    }

    const updatedLive = await Live.findByIdAndUpdate(
      req.params.id,
      { status: 'ended', isActive: false, endedAt: new Date() },
      { new: true }
    );

    io.emit('liveEnded', { _id: String(updatedLive._id) });

    res.json({ message: 'Live ended', live: updatedLive });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
};


// =========================
// JOIN LIVE
// =========================

exports.joinLive = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;

    const live = await Live.findById(id).populate('host', 'name role');

    if (!live) {
      return res.status(404).json({ message: 'Live not found' });
    }

    if (!live.isActive || isExpired(live)) {
      return res.status(400).json({ message: 'Live not active' });
    }

    if (!canViewLive(user, live)) {
      return res.status(403).json({
        message: 'You are not allowed to join this live session',
      });
    }

    res.json({ message: 'Joined live', live });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
};