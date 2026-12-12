// server.js

// ================= IMPORTS =================

const express = require('express');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const cors = require('cors');
const jwt = require('jsonwebtoken');

const http = require('http');
const { Server } = require('socket.io');

const auth = require('./middleware/auth');
const authorizeRole = require('./middleware/authorizeRole');
const User = require('./models/user');
const Driver = require('./models/Driver'); // NOTE: filename case must match exactly on Linux hosts
const Live = require('./models/Live');
const { lagosDay } = require('./utils/fleetTime');
const { runFleetMigration } = require('./utils/fleetMigration');
const SosAlert = require('./models/SosAlert');
const { cleanupDeletedMessages } = require('./utils/cleanupHelper');
const { endExpiredLives } = require('./utils/liveSweeper');
const { canViewLive, isExpired } = require('./utils/liveAccess');


// ================= CONFIG =================

dotenv.config();

const app = express();

// Behind Render/Railway/Nginx the real visitor address arrives in a header.
// Needed for the per-IP rate limit on the public tricycle list.
app.set('trust proxy', 1);

app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json());


// ================= ROUTES =================

// users
const userRoutes = require('./routes/userRoutes');
app.use('/api/users', userRoutes);

// test
const testRoutes = require('./routes/testRoutes');
app.use('/api/test', testRoutes);

// announcements
const announcementRoutes = require('./routes/announcementRoutes');
app.use('/api/announcements', announcementRoutes);

// chat
const chatRoutes = require('./routes/chatRoutes');
app.use('/api/chat', chatRoutes);

// live
const liveRoutes = require('./routes/liveRoutes');
app.use('/api/live', liveRoutes);

// academic
const academicRoutes = require('./routes/academicRoutes');
app.use('/api/academic', academicRoutes);

// departments
const departmentRoutes = require('./routes/departmentRoutes');
app.use('/api/departments', departmentRoutes);

// faculty
const facultyRoutes = require('./routes/facultyRoutes');
app.use('/api/faculties', facultyRoutes);

// rooms
const roomRoutes = require('./routes/roomRoutes');
app.use('/api/rooms', roomRoutes);

// courses
const courseRoutes = require('./routes/courseRoutes');
app.use('/api/courses', courseRoutes);

// lessons
const lessonRoutes = require('./routes/lessonRoutes');
app.use('/api/lessons', lessonRoutes);

const codeRoutes = require('./routes/codeRoutes');
app.use('/api/code', codeRoutes);

// quiz
const quizRoutes = require('./routes/quizRoutes');
app.use('/api/quiz', quizRoutes);

// timetable
const timetableRoutes = require('./routes/timetableRoutes');
app.use('/api/timetable', timetableRoutes);

// personal events
const personalEventRoutes = require('./routes/personalEventRoutes');
app.use('/api/personal-events', personalEventRoutes);

// notifications
const notificationRoutes = require('./routes/notificationRoutes');
app.use('/api/notifications', notificationRoutes);

// showcase
const showcaseRoutes = require('./routes/showcaseRoutes');
app.use('/api/showcase', showcaseRoutes);

// drivers
const driverRoutes = require('./routes/driverRoutes');
app.use('/api/drivers', driverRoutes);

// fleet portal (Fleet Head and fleet admins)
const fleetRoutes = require('./routes/fleetRoutes');
app.use('/api/fleet', fleetRoutes);

// student reports about tricycles
const complaintRoutes = require('./routes/complaintRoutes');
app.use('/api/complaints', complaintRoutes);

// health portal: school health details, Health Head, providers
const healthRoutes = require('./routes/healthRoutes');
app.use('/api/health', healthRoutes);

// providers: pharmacies, clinics and shops (their own sign-in)
const providerRoutes = require('./routes/providerRoutes');
app.use('/api/providers', providerRoutes);

const performanceRoutes = require('./routes/performanceRoutes');
app.use('/api/performance', performanceRoutes);

const aiRoutes = require('./routes/aiRoutes');
app.use('/api/ai', aiRoutes);

// ================= DEFAULT =================

app.get('/', (req, res) => {
  res.send('✅ UniLearn Server is running...');
});

// ================= MONGODB =================

mongoose
  .connect(process.env.MONGO_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  })
  .then(async () => {
    console.log('✅ MongoDB connected successfully');

    // Brings older driver records up to date with the fleet update. Safe to run
    // on every start: once everything is migrated it finds nothing to do. A
    // failure here is logged but never stops the server from starting.
    try {
      await runFleetMigration();
    } catch (err) {
      console.error('Fleet migration failed:', err.message);
    }
  })
  .catch((err) => console.log('❌ MongoDB connection error:', err));

// Run message cleanup every hour
setInterval(cleanupDeletedMessages, 60 * 60 * 1000);


// ================= SERVER + SOCKET =================

const PORT = process.env.PORT || 5001;

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*",
  },
});

app.set("io", io);

// Ends live classes that have used up their time (45 minutes on the free plan)
setInterval(
  () => endExpiredLives(io).catch(e => console.error('Live sweep:', e.message)),
  30 * 1000
);


// ================= SOCKET AUTH =================
// Verifies the JWT sent in socket.handshake.auth.token before any connection
// is accepted, then looks the identity up in the DB so role/faculty/department
// are trustworthy. The token's role decides which collection is checked:
//   role 'driver'  -> Driver collection (fleet portal)
//   anything else  -> User collection (UniWeb)
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // ----- Driver (or fleet admin) -----
    if (decoded.role === 'driver') {
      const driver = await Driver.findById(decoded.id).select('name accountStatus isFleetAdmin');
      if (!driver) return next(new Error('User not found'));

      socket.userData = {
        id: driver._id,
        name: driver.name,
        role: 'driver',
        approved: driver.accountStatus === 'approved',
        isFleetAdmin: !!driver.isFleetAdmin,
      };
      return next();
    }

    // ----- UniWeb user -----
    const user = await User.findById(decoded.id).select('name role faculty department level isFleetHead');
    if (!user) return next(new Error('User not found'));

    socket.userData = {
      id: user._id,
      name: user.name,
      role: user.role,
      faculty: user.faculty,
      department: user.department,
      level: user.level,
      isFleetHead: !!user.isFleetHead,
    };
    return next();
  } catch (err) {
    next(new Error('Authentication failed'));
  }
});


// ================= HELPERS =================

// Marks a driver offline and tells all clients. Safe to call more than once.
async function setDriverOffline(driverId) {
  try {
    await Driver.findByIdAndUpdate(driverId, {
      isOnShift: false,
      shiftStartedAt: null,
      status: 'offline',
    });
    io.emit('driverOffline', { driverId: String(driverId) });
  } catch (err) {
    console.error('Driver offline error:', err.message);
  }
}


// ================= DRIVER SOCKETS =================
// Drivers get their own small set of events. They never reach the chat, live
// class or WebRTC handlers below, so a driver account cannot join student or
// lecturer rooms or inject messages into them.

function handleDriverSocket(socket) {
  const user = socket.userData;
  const driverId = String(user.id);

  // Everyone hears about their own account (e.g. "you were approved")
  socket.join(`driver_${driverId}`);
  // Only approved drivers receive fleet-wide messages
  if (user.approved) {
    socket.join('fleet_drivers');
    if (user.isFleetAdmin) socket.join('fleet_admins');
  }

  // Location + seats while on shift. Identity comes from the verified socket,
  // never from the message, and the database must agree the driver is
  // approved, has agreed to share location, and has a tricycle for today.
  socket.on('driverLocation', async (data) => {
    try {
      const { lat, lng, availableSeats } = data || {};

      // Valid coordinates only
      const validCoord =
        Number.isFinite(lat) && Number.isFinite(lng) &&
        Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      if (!validCoord) return;

      // Seats must be a sane whole number; status is derived here, never
      // taken from the client (findOneAndUpdate does not enforce the enum).
      const seats =
        Number.isInteger(availableSeats) && availableSeats >= 0 && availableSeats <= 20
          ? availableSeats
          : undefined;

      const updatedAt = new Date();
      const set = {
        currentLocation: { lat, lng, updatedAt },
        isOnShift: true,
        status: seats === 0 ? 'full' : 'active',
      };
      if (seats !== undefined) set.availableSeats = seats;

      // "Yesterday" is allowed so a shift that runs past midnight keeps working
      const doc = await Driver.findOneAndUpdate(
        {
          _id: driverId,
          accountStatus: 'approved',
          locationConsent: true,
          currentVehicle: { $ne: null },
          checkedInDay: { $in: [lagosDay(), lagosDay(-1)] },
        },
        { $set: set },
        { new: true }
      ).select('totalSeats availableSeats shiftStartedAt');

      if (!doc) return; // not allowed to broadcast: ignore silently

      // A shift revived after a dropped connection has no start time yet
      if (!doc.shiftStartedAt) {
        await Driver.updateOne({ _id: driverId, shiftStartedAt: null }, { $set: { shiftStartedAt: updatedAt } });
      }

      // Never show more free seats than the tricycle has
      let outSeats = doc.availableSeats;
      if (outSeats > doc.totalSeats) {
        outSeats = doc.totalSeats;
        await Driver.updateOne({ _id: driverId }, { $set: { availableSeats: outSeats } });
      }

      io.emit('driverLocationUpdate', {
        driverId,
        lat,
        lng,
        availableSeats: outSeats,
        status: outSeats === 0 ? 'full' : 'active',
        updatedAt,
      });
    } catch (err) {
      console.error('Driver location error:', err.message);
    }
  });

  // Live position while an SOS alert is active. Separate from shift tracking, so
  // an alert raised off shift never puts the driver on the public map.
  let lastSosLocation = 0;
  socket.on('sosLocation', async (data) => {
    try {
      const now = Date.now();
      if (now - lastSosLocation < 1000) return; // at most one update a second
      lastSosLocation = now;

      const { lat, lng } = data || {};
      const validCoord =
        Number.isFinite(lat) && Number.isFinite(lng) &&
        Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      if (!validCoord) return;

      const updatedAt = new Date();
      const alert = await SosAlert.findOneAndUpdate(
        { driver: driverId, active: true },
        { $set: { location: { lat, lng, updatedAt } } },
        { new: true }
      ).select('_id');
      if (!alert) return; // no active alert: ignore

      io.to('fleet_admins').emit('sosLocation', { alertId: String(alert._id), lat, lng, updatedAt });
    } catch (err) {
      console.error('SOS location error:', err.message);
    }
  });

  // Driver ends their shift manually
  socket.on('driverDisconnect', async () => {
    await setDriverOffline(driverId);
  });

  // If the connection drops, take them off shift
  socket.on('disconnect', async () => {
    await setDriverOffline(driverId);
    console.log('🔴 Driver disconnected:', socket.id);
  });
}


// ================= ONLINE USERS =================

let onlineUsers = [];


// ================= SOCKET =================

io.on("connection", (socket) => {

  console.log("🟢 Connected:", socket.id, "as", socket.userData?.name);

  // Drivers are handled separately and never reach the handlers below
  if (socket.userData?.role === 'driver') {
    handleDriverSocket(socket);
    return;
  }

  // Fleet Head and Super Admin receive fleet-admin alerts (e.g. SOS)
  if (socket.userData?.isFleetHead || socket.userData?.role === 'admin') {
    socket.join('fleet_admins');
  }


// ================= JOIN ROOM =================

  socket.on("joinRoom", (room) => {

    const user = socket.userData;

    if (!user) {
      console.log("Blocked joinRoom: no user identity on socket");
      return;
    }

    // Super admin — global, bulletin, resources only
    if (user.role === "admin") {
      const isAllowed =
        room === "global" ||
        room.endsWith("_bulletin") ||
        room.endsWith("_resources");
      if (isAllowed) {
        socket.join(room);
        console.log("Joined room:", room);
      } else {
        console.log("Blocked joinRoom: admin tried to join private room", room);
      }
      return;
    }

    // Global room — everyone can join
    if (room === "global") {
      socket.join(room);
      console.log("Joined room:", room);
      return;
    }

    // Faculty bulletin — lecturers, faculty_admin, students of same faculty
    if (room.endsWith("_bulletin")) {
      const faculty = room.replace("_bulletin", "");
      if (user.faculty === faculty) {
        socket.join(room);
        console.log("Joined room:", room);
      } else {
        console.log("Blocked joinRoom: wrong faculty for bulletin", room);
      }
      return;
    }

    // Department admin — lecturer rooms + resources in their department
    if (user.role === "department_admin") {
      const allowedRooms = [
        "lecturers_global",
        `${user.faculty}_lecturer`,
        `${user.faculty}_${user.department}_lecturer`,
      ];
      const isResourcesRoom =
        room.startsWith(`${user.faculty}_${user.department}`) &&
        room.endsWith("_resources");

      if (allowedRooms.includes(room) || isResourcesRoom) {
        socket.join(room);
        console.log("Joined room:", room);
      } else {
        console.log("Blocked joinRoom: department_admin tried to join", room);
      }
      return;
    }

    // Lecturers
    if (user.role === "lecturer") {
      const allowedRooms = [
        "lecturers_global",
        `${user.faculty}_lecturer`,
        `${user.faculty}_${user.department}_lecturer`,
      ];
      const isResourcesRoom =
        room.startsWith(`${user.faculty}_${user.department}`) &&
        room.endsWith("_resources");

      if (allowedRooms.includes(room) || isResourcesRoom) {
        socket.join(room);
        console.log("Joined room:", room);
      } else {
        console.log("Blocked joinRoom: lecturer tried to join", room);
      }
      return;
    }

    // Students
    if (user.role === "student") {
      const allowedGeneral =
        `${user.faculty}_${user.department}_${user.level}_general`;
      const allowedResources =
        `${user.faculty}_${user.department}_${user.level}_resources`;

      if (room === allowedGeneral || room === allowedResources) {
        socket.join(room);
        console.log("Joined room:", room);
      } else {
        console.log("Blocked joinRoom: student tried to join", room);
      }
      return;
    }

  });

  // ================= LEAVE ROOM =================

  socket.on("leaveRoom", (room) => {
    socket.leave(room);
    console.log("Left room:", room);
  });


// ================= USER ONLINE =================

  socket.on("userOnline", () => {
    const user = socket.userData;
    if (!user) return;

    onlineUsers.push({
      id: socket.id,
      name: user.name,
      role: user.role,
    });

    io.emit("onlineUsers", onlineUsers);
  });


  // ================= JOIN LIVE ROOM =================

  const liveRooms = new Set();
  let pendingJoin = Promise.resolve();

  async function joinIfAllowed({ room, liveId }) {
    try {
      const user = socket.userData;
      const live = await Live.findById(liveId);

      if (!live || !live.isActive) return;
      if (typeof room !== "string" || !room.includes(String(live._id))) {
        console.log("Blocked joinLiveRoom: room does not match session", room);
        return;
      }

      // Same rules as the joinLive endpoint (see utils/liveAccess.js)
      if (isExpired(live) || !canViewLive(user, live)) {
        console.log("Blocked joinLiveRoom: not allowed in this class", user.name);
        return;
      }

      socket.join(room);
      liveRooms.add(room);
      console.log("📡 Joined live room:", room);
    } catch (err) {
      console.error("joinLiveRoom error:", err.message);
    }
  }

  socket.on("joinLiveRoom", (data) => {
    pendingJoin = joinIfAllowed(data || {});
  });


  // ================= LIVE ROOM EVENTS + WEBRTC =================
  // Only relayed for live rooms this socket was allowed into

  async function relay(room, event, payload) {
    await pendingJoin;
    if (liveRooms.has(room) && socket.rooms.has(room)) {
      socket.to(room).emit(event, payload);
    }
  }

  socket.on("webrtc-offer", (d) => relay(d?.room, "webrtc-offer", { offer: d?.offer }));
  socket.on("webrtc-answer", (d) => relay(d?.room, "webrtc-answer", { answer: d?.answer }));
  socket.on("webrtc-candidate", (d) => relay(d?.room, "webrtc-candidate", { candidate: d?.candidate }));

  // Triggers the lecturer to send an offer to the new student
  socket.on("liveRoomJoined", (d) => relay(d?.room, "studentJoined", { user: d?.user }));


  // ================= DISCONNECT =================

  socket.on("disconnect", async () => {

    onlineUsers = onlineUsers.filter(
      u => u.id !== socket.id
    );

    io.emit("onlineUsers", onlineUsers);

    console.log("🔴 Disconnected:", socket.id);

  });

});


// ================= STALE DRIVER SWEEP =================
// Marks drivers offline when their phone stops sending location for 5 minutes.
// (The driver app sends a heartbeat every ~20s even when parked, so a
// connected-but-stationary driver is not swept.)

const STALE_MS = 5 * 60 * 1000;

setInterval(async () => {
  try {
    const cutoff = new Date(Date.now() - STALE_MS);
    const stale = await Driver.find({
      isOnShift: true,
      $or: [
        { 'currentLocation.updatedAt': { $lt: cutoff } },
        { 'currentLocation.updatedAt': null, updatedAt: { $lt: cutoff } },
      ],
    }).select('_id');

    if (!stale.length) return;
    const ids = stale.map(d => d._id);

    await Driver.updateMany(
      { _id: { $in: ids } },
      {
        isOnShift: false,
        shiftStartedAt: null,
        status: 'offline',
        'currentLocation.lat': null,
        'currentLocation.lng': null,
        'currentLocation.updatedAt': null,
      }
    );

    ids.forEach(id => io.emit('driverOffline', { driverId: String(id) }));
  } catch (err) {
    console.error('Driver sweep error:', err.message);
  }
}, 30 * 1000);


// ================= START =================

server.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});