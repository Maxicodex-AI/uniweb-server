const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const QuizAttempt = require('../models/QuizAttempt');
const Quiz = require('../models/Quiz');
const Course = require('../models/Course');
const Lesson = require('../models/Lesson');
const Progress = require('../models/Progress');
const { BANDS, gradeFor } = require('../utils/gradeScale');

const MIN_COHORT = 5;    // class average is hidden below this many students
const WEAK_BELOW = 60;   // a course average under this gets improvement tips
const TREND_POINTS = 10;

const round1 = n => Math.round(n * 10) / 10;
const avg = list => (list.length ? list.reduce((s, n) => s + n, 0) / list.length : 0);
const plural = (n, one, many) => (n === 1 ? one : many);
const percentOf = a =>
  typeof a.percentage === 'number'
    ? a.percentage
    : a.totalPoints ? (a.score / a.totalPoints) * 100 : 0;

router.get('/me', auth, async (req, res) => {
  try {
    const studentId = req.user._id;

    // Latest attempt per quiz, in the order they were taken
    const attempts = await QuizAttempt.find({ student: studentId }).sort({ _id: 1 }).lean();
    const latestByQuiz = new Map();
    attempts.forEach(a => { if (a.quiz) latestByQuiz.set(String(a.quiz), a); });
    const mine = [...latestByQuiz.values()].sort((a, b) => String(a._id).localeCompare(String(b._id)));

    const quizzes = await Quiz.find({ _id: { $in: mine.map(a => a.quiz) } })
      .select('title course lesson').lean();
    const quizMap = new Map(quizzes.map(q => [String(q._id), q]));

    const courseIds = [...new Set(quizzes.filter(q => q.course).map(q => String(q.course)))];
    const courses = await Course.find({ _id: { $in: courseIds } }).select('code title').lean();
    const courseMap = new Map(courses.map(c => [String(c._id), c]));

    const scored = [];
    const byCourse = new Map();
    mine.forEach(a => {
      const q = quizMap.get(String(a.quiz));
      if (!q) return;
      const percent = round1(percentOf(a));
      const courseId = q.course ? String(q.course) : null;
      scored.push({
        percent,
        passed: !!a.passed,
        courseId,
        title: q.title || 'Quiz',
        date: a.createdAt || a._id.getTimestamp(),
      });
      if (courseId) {
        if (!byCourse.has(courseId)) byCourse.set(courseId, []);
        byCourse.get(courseId).push(percent);
      }
    });

    // Class average per course, only when enough students have taken its quizzes
    const classAverages = {};
    if (courseIds.length) {
      const courseQuizzes = await Quiz.find({ course: { $in: courseIds } }).select('_id course').lean();
      const quizCourse = new Map(courseQuizzes.map(q => [String(q._id), String(q.course)]));
      const everyone = await QuizAttempt.find({ quiz: { $in: courseQuizzes.map(q => q._id) } })
        .select('student quiz percentage score totalPoints').sort({ _id: 1 }).lean();

      const latest = new Map(); // student:quiz -> percent (later attempts overwrite earlier ones)
      everyone.forEach(a => latest.set(`${a.student}:${a.quiz}`, percentOf(a)));

      const perStudent = new Map(); // course:student -> percents
      latest.forEach((percent, key) => {
        const [student, quiz] = key.split(':');
        const course = quizCourse.get(quiz);
        if (!course) return;
        const k = `${course}:${student}`;
        if (!perStudent.has(k)) perStudent.set(k, []);
        perStudent.get(k).push(percent);
      });

      const perCourse = new Map(); // course -> one average per student
      perStudent.forEach((percents, k) => {
        const course = k.split(':')[0];
        if (!perCourse.has(course)) perCourse.set(course, []);
        perCourse.get(course).push(avg(percents));
      });

      perCourse.forEach((studentAverages, course) => {
        if (studentAverages.length >= MIN_COHORT) classAverages[course] = round1(avg(studentAverages));
      });
    }

    const courseStats = [...byCourse.entries()]
      .map(([courseId, percents]) => {
        const c = courseMap.get(courseId) || {};
        const average = avg(percents);
        return {
          courseId,
          code: c.code || 'Course',
          title: c.title || '',
          average: round1(average),
          grade: gradeFor(average),
          quizzesTaken: percents.length,
          classAverage: classAverages[courseId] ?? null,
        };
      })
      .sort((a, b) => b.average - a.average);

    const percents = scored.map(s => s.percent);
    const summary = {
      quizzesTaken: scored.length,
      quizzesPassed: scored.filter(s => s.passed).length,
      average: round1(avg(percents)),
      highest: percents.length ? Math.max(...percents) : 0,
      lowest: percents.length ? Math.min(...percents) : 0,
    };

    const gradeDistribution = BANDS.map(b => ({ grade: b.grade, min: b.min, count: 0 }));
    percents.forEach(p => {
      gradeDistribution.find(g => g.grade === gradeFor(p)).count += 1;
    });

    const trend = scored.slice(-TREND_POINTS).map(s => {
      const c = s.courseId ? courseMap.get(s.courseId) : null;
      return { label: c?.code || 'Quiz', title: s.title, percent: s.percent, date: s.date };
    });

    // ===== Improvement tips (plain rules, no AI) =====
    const tips = [];
    const weakest = courseStats.length ? courseStats[courseStats.length - 1] : null;

    if (weakest && weakest.average < WEAK_BELOW) {
      const href = `/learning-hub/course/${weakest.courseId}`;
      tips.push({
        text: `Your lowest course average is ${weakest.code} at ${weakest.average}%. Go back over its lesson notes before your next quiz.`,
        href,
      });

      const lessons = await Lesson.find({ course: weakest.courseId, status: 'published' }).select('_id').lean();
      if (lessons.length) {
        const done = await Progress.countDocuments({
          student: studentId,
          lesson: { $in: lessons.map(l => l._id) },
          completionPercentage: { $gte: 100 },
        });
        if (done < lessons.length) {
          tips.push({
            text: `You have finished ${done} of ${lessons.length} lessons in ${weakest.code}. Completing the rest should help.`,
            href,
          });
        }
      }

      const courseQuizzes = await Quiz.find({ course: weakest.courseId, isPublished: true }).select('_id').lean();
      const untaken = courseQuizzes.filter(q => !latestByQuiz.has(String(q._id))).length;
      if (untaken > 0) {
        tips.push({
          text: `${untaken} published ${plural(untaken, 'quiz', 'quizzes')} in ${weakest.code} ${plural(untaken, 'has', 'have')} not been taken yet.`,
          href,
        });
      }
    }

    const failed = scored.filter(s => !s.passed).length;
    if (failed > 0) {
      tips.push({
        text: `You did not reach the pass mark on ${failed} ${plural(failed, 'quiz', 'quizzes')}. Open each one from its lesson's Quiz tab to review the explanations.`,
      });
    }

    if (percents.length >= 4) {
      const recent = avg(percents.slice(-2));
      const earlier = avg(percents.slice(0, -2));
      if (earlier - recent >= 10) {
        tips.push({
          text: `Your last two quiz scores average ${round1(recent)}%, below your earlier average of ${round1(earlier)}%.`,
        });
      }
    }

    if (tips.length === 0 && scored.length > 0) {
      tips.push({
        text: summary.average >= 70
          ? 'Your scores are steady. Keep taking the quiz at the end of each lesson.'
          : 'Keep taking the quiz at the end of each lesson to build up your results.',
      });
    }

    res.json({
      empty: scored.length === 0,
      summary,
      courses: courseStats,
      gradeDistribution,
      trend,
      tips: tips.slice(0, 4),
    });
  } catch (err) {
    console.error('Performance error:', err);
    res.status(500).json({ message: err.message || 'Server error' });
  }
});

module.exports = router;