// utils/liveAccess.js
// One place for the live-class rules, used by the REST controller and the
// socket handlers so the two can never disagree.

// Free plan: no class may run longer than this.
const MAX_LIVE_MINUTES = 45;

// Works for a Mongoose user (_id), a socket user (id), a populated host
// object or a plain id.
const idOf = (v) => {
  if (!v) return '';
  if (v._id) return String(v._id);
  if (v.id) return String(v.id);
  return String(v);
};

const targetsDepartmentOf = (live, user) =>
  (live.targets || []).some(
    (t) => t.faculty === user.faculty && t.department === user.department
  );

const isHost = (user, live) => idOf(live.host) === idOf(user);

const isInvitedLecturer = (user, live) =>
  !!live.invitedLecturer && idOf(live.invitedLecturer) === idOf(user);

// ----- Where may this person start a class? -----
function canTarget(user, target) {
  if (user.role === 'admin') return true;
  if (user.role === 'faculty_admin') return target.faculty === user.faculty;
  if (user.role === 'department_admin') {
    return target.faculty === user.faculty && target.department === user.department;
  }
  return true; // lecturers may teach across departments
}

// ----- Who can see a class, and who can join it? -----
function canViewLive(user, live) {
  switch (user.role) {
    case 'admin':
      return true;
    case 'faculty_admin':
      return (
        live.hostFaculty === user.faculty ||
        (live.targets || []).some((t) => t.faculty === user.faculty)
      );
    case 'department_admin':
      return (
        (live.hostFaculty === user.faculty && live.hostDepartment === user.department) ||
        targetsDepartmentOf(live, user)
      );
    case 'lecturer':
      return isHost(user, live) || isInvitedLecturer(user, live) || targetsDepartmentOf(live, user);
    case 'student':
      return live.level === user.level && targetsDepartmentOf(live, user);
    default:
      return false;
  }
}

// ----- Who can end it? -----
// A class belongs to its host's department. Admins of other departments whose
// students attend can see it but cannot end it.
function canEndLive(user, live) {
  if (user.role === 'admin') return true;
  if (isHost(user, live) || isInvitedLecturer(user, live)) return true;

  if (user.role === 'faculty_admin') {
    return (
      live.hostFaculty === user.faculty &&
      ['lecturer', 'student', 'department_admin'].includes(live.hostRole)
    );
  }
  if (user.role === 'department_admin') {
    return (
      live.hostFaculty === user.faculty &&
      live.hostDepartment === user.department &&
      ['lecturer', 'student'].includes(live.hostRole)
    );
  }
  return false;
}

const isExpired = (live) => !!live.endsAt && new Date(live.endsAt) <= new Date();

// Same visibility rule as canViewLive, as a MongoDB filter for the list.
function visibilityFilter(user) {
  const now = new Date();
  const base = [
    { isActive: true },
    { $or: [{ endsAt: { $gt: now } }, { endsAt: { $exists: false } }] },
  ];

  let who = {};
  switch (user.role) {
    case 'admin':
      break;
    case 'faculty_admin':
      who = { $or: [{ hostFaculty: user.faculty }, { 'targets.faculty': user.faculty }] };
      break;
    case 'department_admin':
      who = {
        $or: [
          { hostFaculty: user.faculty, hostDepartment: user.department },
          { targets: { $elemMatch: { faculty: user.faculty, department: user.department } } },
        ],
      };
      break;
    case 'lecturer':
      who = {
        $or: [
          { host: user._id },
          { invitedLecturer: user._id },
          { targets: { $elemMatch: { faculty: user.faculty, department: user.department } } },
        ],
      };
      break;
    case 'student':
      who = {
        level: user.level,
        targets: { $elemMatch: { faculty: user.faculty, department: user.department } },
      };
      break;
    default:
      who = { _id: null }; // matches nothing
  }
  return { $and: [...base, who] };
}

module.exports = {
  MAX_LIVE_MINUTES,
  idOf,
  canTarget,
  canViewLive,
  canEndLive,
  isExpired,
  visibilityFilter,
};