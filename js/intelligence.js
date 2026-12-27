export const DEFAULT_PLANNING_PREFERENCES = Object.freeze({
  dailyStudyHours: 6,
  lectureDurationHours: 1
});

export const RISK_LABELS = Object.freeze({
  critical: "حرجة",
  high: "ضغط مرتفع",
  moderate: "تحتاج متابعة",
  stable: "مستقرة",
  unknown: "غير محددة"
});

const STATUS_WEIGHTS = Object.freeze({
  notStarted: 1,
  needsReview: 0.35,
  mastered: 0
});

const DIFFICULTY_MULTIPLIERS = Object.freeze({
  easy: 0.85,
  medium: 1,
  hard: 1.25
});

function dateDifference(from, to) {
  const [fromYear, fromMonth, fromDay] = String(from).split("-").map(Number);
  const [toYear, toMonth, toDay] = String(to).split("-").map(Number);
  if (![fromYear, fromMonth, fromDay, toYear, toMonth, toDay].every(Number.isFinite)) return NaN;
  return Math.round((Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / 86400000);
}

function getAvailableStudyHours(startDate, dayCount, preferences) {
  const defaultHours = Number(preferences.dailyStudyHours) || DEFAULT_PLANNING_PREFERENCES.dailyStudyHours;
  const dailyHoursByDate = preferences.dailyHoursByDate && typeof preferences.dailyHoursByDate === "object"
    ? preferences.dailyHoursByDate : {};
  let total = 0;
  for (let offset = 0; offset < dayCount; offset += 1) {
    const date = addDays(startDate, offset);
    const override = Number(dailyHoursByDate[date]);
    total += Number.isFinite(override) && override >= 0.5 && override <= 16 ? override : defaultHours;
  }
  return Number(total.toFixed(2));
}

function getLectureType(appointment) {
  if (appointment?.kind === "theoryExam") return "theory";
  if (appointment?.kind === "practicalExam") return "practical";
  return null;
}

export function calculateLectureWorkload({
  subjectId,
  lectures = [],
  lectureType = null,
  difficulty = "medium",
  lectureDurationHours = DEFAULT_PLANNING_PREFERENCES.lectureDurationHours
}) {
  const tracked = lectures.filter((lecture) =>
    lecture.subjectId === subjectId
    && lecture.source !== "library"
    && (!lectureType || lecture.type === lectureType)
  );
  const counts = { notStarted: 0, needsReview: 0, mastered: 0 };
  let weightedLectures = 0;

  for (const lecture of tracked) {
    const status = Object.hasOwn(STATUS_WEIGHTS, lecture.status) ? lecture.status : "notStarted";
    counts[status] += 1;
    weightedLectures += STATUS_WEIGHTS[status];
  }

  const duration = Number(lectureDurationHours);
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_PLANNING_PREFERENCES.lectureDurationHours;
  const difficultyMultiplier = DIFFICULTY_MULTIPLIERS[difficulty] || DIFFICULTY_MULTIPLIERS.medium;
  const requiredHours = weightedLectures * safeDuration * difficultyMultiplier;

  return {
    lectureCount: tracked.length,
    counts,
    weightedLectures: Number(weightedLectures.toFixed(2)),
    difficultyMultiplier,
    requiredHours: Number(requiredHours.toFixed(2))
  };
}

export function classifyAcademicRisk(requiredHours, availableHours, hasTrackedLectures = true) {
  if (!hasTrackedLectures) {
    return { level: "unknown", label: RISK_LABELS.unknown, ratio: null };
  }
  if (requiredHours <= 0) {
    return { level: "stable", label: RISK_LABELS.stable, ratio: 0 };
  }

  const safeAvailable = Number.isFinite(availableHours) ? Math.max(0, availableHours) : 0;
  const ratio = safeAvailable > 0 ? requiredHours / safeAvailable : Infinity;
  const level = ratio > 1
    ? "critical"
    : ratio >= 0.75
      ? "high"
      : ratio >= 0.45 ? "moderate" : "stable";

  return {
    level,
    label: RISK_LABELS[level],
    ratio: Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : null
  };
}

function recommendationFor(level) {
  return ({
    critical: "الوقت المتاح أقل من حجم العمل المتوقع. ابدأ التحضير مبكراً وأعد توزيع وقتك.",
    high: "الضغط مرتفع. وزّع التحضير على الأيام السابقة ولا تؤجل المادة إلى ما بعد الامتحان السابق.",
    moderate: "الفترة قابلة للإدارة، لكن تحتاج إلى التزام بخطة موزعة.",
    stable: "الوقت المتاح مناسب لحجم العمل الحالي.",
    unknown: "لا توجد محاضرات مسجلة كافية لتقدير حجم التحضير."
  })[level];
}

export function analyzeExamRisk({
  appointment,
  subject,
  lectures = [],
  preferences = DEFAULT_PLANNING_PREFERENCES,
  today = new Date().toISOString().slice(0, 10)
}) {
  if (!appointment?.date || !subject?.id) {
    return { level: "unknown", label: RISK_LABELS.unknown, recommendation: recommendationFor("unknown") };
  }

  const daysRemaining = dateDifference(today, appointment.date);
  if (!Number.isFinite(daysRemaining) || daysRemaining < 0) {
    return { level: "unknown", label: RISK_LABELS.unknown, recommendation: recommendationFor("unknown") };
  }

  const workload = calculateLectureWorkload({
    subjectId: subject.id,
    lectures,
    lectureType: getLectureType(appointment),
    difficulty: subject.difficulty || "medium",
    lectureDurationHours: subject.lectureDurationHours ?? preferences.lectureDurationHours ?? DEFAULT_PLANNING_PREFERENCES.lectureDurationHours
  });
  const availableHours = getAvailableStudyHours(today, daysRemaining, preferences);
  const risk = classifyAcademicRisk(workload.requiredHours, availableHours, workload.lectureCount > 0);

  return {
    ...risk,
    ...workload,
    daysRemaining,
    availableHours: Number(availableHours.toFixed(2)),
    recommendation: recommendationFor(risk.level)
  };
}

export function analyzeExamInterval({
  fromAppointment,
  toAppointment,
  toSubject,
  lectures = [],
  preferences = DEFAULT_PLANNING_PREFERENCES
}) {
  if (!fromAppointment?.date || !toAppointment?.date || !toSubject?.id) {
    return { level: "unknown", label: RISK_LABELS.unknown, recommendation: recommendationFor("unknown") };
  }

  const daysBetweenExams = dateDifference(fromAppointment.date, toAppointment.date);
  if (!Number.isFinite(daysBetweenExams) || daysBetweenExams < 0) {
    return { level: "unknown", label: RISK_LABELS.unknown, recommendation: recommendationFor("unknown") };
  }

  const gapDays = Math.max(0, daysBetweenExams - 1);
  const workload = calculateLectureWorkload({
    subjectId: toSubject.id,
    lectures,
    lectureType: getLectureType(toAppointment),
    difficulty: toSubject.difficulty || "medium",
    lectureDurationHours: toSubject.lectureDurationHours ?? preferences.lectureDurationHours ?? DEFAULT_PLANNING_PREFERENCES.lectureDurationHours
  });
  const availableHours = getAvailableStudyHours(addDays(fromAppointment.date, 1), gapDays, preferences);
  const risk = classifyAcademicRisk(workload.requiredHours, availableHours, workload.lectureCount > 0);

  return {
    ...risk,
    ...workload,
    gapDays,
    availableHours: Number(availableHours.toFixed(2)),
    recommendation: recommendationFor(risk.level)
  };
}


function addDays(date, amount) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + amount));
  return value.toISOString().slice(0, 10);
}

function formatDateKey(date) {
  return new Intl.DateTimeFormat("ar", { weekday: "short", day: "numeric", month: "short" })
    .format(new Date(`${date}T12:00:00`));
}

export function generateStudyPlan({
  appointments = [],
  subjects = [],
  lectures = [],
  preferences = DEFAULT_PLANNING_PREFERENCES,
  today = new Date().toISOString().slice(0, 10),
  fromDate = today,
  throughDate = null,
  examIds = null
}) {
  const planStartDate = fromDate > today ? fromDate : today;
  const taskDays = preferences.taskDays && typeof preferences.taskDays === "object" ? preferences.taskDays : {};
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const exams = appointments
    .filter((appointment) => appointment?.date >= planStartDate
      && (!throughDate || appointment.date <= throughDate)
      && (!Array.isArray(examIds) || examIds.includes(appointment.id))
      && !appointment.examOutcome
      && (appointment.kind === "theoryExam" || appointment.kind === "practicalExam"))
    .sort((left, right) => left.date.localeCompare(right.date)
      || String(left.time || "").localeCompare(String(right.time || "")));

  if (!exams.length) return { days: [], unscheduledTasks: [], totalHours: 0, scheduledHours: 0 };

  const tasks = [];
  for (const exam of exams) {
    const subject = subjectById.get(exam.subjectId);
    if (!subject) continue;
    const lectureType = getLectureType(exam);
    const duration = Number(subject.lectureDurationHours) || DEFAULT_PLANNING_PREFERENCES.lectureDurationHours;
    const multiplier = DIFFICULTY_MULTIPLIERS[subject.difficulty] || DIFFICULTY_MULTIPLIERS.medium;
    for (const lecture of lectures) {
      if (lecture.subjectId !== subject.id || lecture.source === "library" || lecture.type !== lectureType) continue;
      const status = Object.hasOwn(STATUS_WEIGHTS, lecture.status) ? lecture.status : "notStarted";
      const weight = STATUS_WEIGHTS[status];
      if (weight <= 0) continue;
      tasks.push({
        id: `${exam.id}:${lecture.id}`,
        lectureId: lecture.id,
        lectureTitle: lecture.title || "محاضرة بدون عنوان",
        subjectId: subject.id,
        subjectName: subject.name,
        examId: exam.id,
        examDate: exam.date,
        examKind: exam.kind,
        taskType: status === "needsReview" ? "review" : "study",
        remainingHours: Number((duration * multiplier * weight).toFixed(2))
      });
    }
  }

  tasks.sort((left, right) => left.examDate.localeCompare(right.examDate)
    || (left.taskType === right.taskType ? 0 : left.taskType === "study" ? -1 : 1)
    || left.subjectName.localeCompare(right.subjectName, "ar"));

  const remaining = tasks.map((task) => ({ ...task, remaining: task.remainingHours }));
  const lastExamDate = exams[exams.length - 1].date;
  const dailyStudyHours = Number(preferences.dailyStudyHours) || DEFAULT_PLANNING_PREFERENCES.dailyStudyHours;
  const dailyHoursByDate = preferences.dailyHoursByDate && typeof preferences.dailyHoursByDate === "object"
    ? preferences.dailyHoursByDate : {};
  const days = [];
  let scheduledHours = 0;

  for (let date = planStartDate; date < lastExamDate; date = addDays(date, 1)) {
    const configuredHours = Number(dailyHoursByDate[date]);
    const capacityHours = Number.isFinite(configuredHours) && configuredHours >= 0.5 && configuredHours <= 16
      ? configuredHours : dailyStudyHours;
    let available = capacityHours;
    const dayTasks = [];

    for (const task of remaining) {
      if (available <= 0) break;
      if (task.remaining <= 0 || task.examDate <= date) continue;
      if (taskDays[task.id] && taskDays[task.id] !== date) continue;
      const hours = Math.min(task.remaining, available);
      if (hours <= 0) continue;
      dayTasks.push({
        ...task,
        hours: Number(hours.toFixed(2)),
        remaining: undefined
      });
      task.remaining = Number((task.remaining - hours).toFixed(2));
      available = Number((available - hours).toFixed(2));
      scheduledHours = Number((scheduledHours + hours).toFixed(2));
    }

    if (dayTasks.length) {
      days.push({
        date,
        dateLabel: formatDateKey(date),
        capacityHours,
        usedHours: Number((capacityHours - available).toFixed(2)),
        tasks: dayTasks
      });
    }
  }

  const unscheduledTasks = remaining
    .filter((task) => task.remaining > 0)
    .map((task) => ({ ...task, remainingHours: task.remaining, remaining: undefined }));

  return {
    days,
    unscheduledTasks,
    totalHours: Number(tasks.reduce((sum, task) => sum + task.remainingHours, 0).toFixed(2)),
    scheduledHours
  };
}
