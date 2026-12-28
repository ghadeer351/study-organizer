export const REFERENCE_STUDY_HOURS_PER_DAY = 6;
export const DEFAULT_LECTURE_DURATION_HOURS = 1;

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

function getAvailableStudyHours(dayCount) {
  return Number((Math.max(0, dayCount) * REFERENCE_STUDY_HOURS_PER_DAY).toFixed(2));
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
  lectureDurationHours = DEFAULT_LECTURE_DURATION_HOURS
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
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_LECTURE_DURATION_HOURS;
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

export function analyzeExamRisk({
  appointment,
  subject,
  lectures = [],
  today = new Date().toISOString().slice(0, 10)
}) {
  if (!appointment?.date || !subject?.id) {
    return { level: "unknown", label: RISK_LABELS.unknown };
  }

  const daysRemaining = dateDifference(today, appointment.date);
  if (!Number.isFinite(daysRemaining) || daysRemaining < 0) {
    return { level: "unknown", label: RISK_LABELS.unknown };
  }

  const workload = calculateLectureWorkload({
    subjectId: subject.id,
    lectures,
    lectureType: getLectureType(appointment),
    difficulty: subject.difficulty || "medium",
    lectureDurationHours: subject.lectureDurationHours ?? DEFAULT_LECTURE_DURATION_HOURS
  });
  const availableHours = getAvailableStudyHours(daysRemaining);
  const risk = workload.lectureCount > 0
    ? { ...classifyAcademicRisk(workload.requiredHours, availableHours, true), basis: "workload-and-time" }
    : classifyTimeOnlyRisk(daysRemaining);

  return {
    ...risk,
    ...workload,
    daysRemaining,
    availableHours: Number(availableHours.toFixed(2)),
  };
}

export function analyzeExamInterval({
  fromAppointment,
  toAppointment,
  toSubject,
  lectures = []
}) {
  if (!fromAppointment?.date || !toAppointment?.date || !toSubject?.id) {
    return { level: "unknown", label: RISK_LABELS.unknown };
  }

  const daysBetweenExams = dateDifference(fromAppointment.date, toAppointment.date);
  if (!Number.isFinite(daysBetweenExams) || daysBetweenExams < 0) {
    return { level: "unknown", label: RISK_LABELS.unknown };
  }

  const gapDays = Math.max(0, daysBetweenExams - 1);
  const workload = calculateLectureWorkload({
    subjectId: toSubject.id,
    lectures,
    lectureType: getLectureType(toAppointment),
    difficulty: toSubject.difficulty || "medium",
    lectureDurationHours: toSubject.lectureDurationHours ?? DEFAULT_LECTURE_DURATION_HOURS
  });
  const availableHours = getAvailableStudyHours(gapDays);
  const risk = workload.lectureCount > 0
    ? { ...classifyAcademicRisk(workload.requiredHours, availableHours, true), basis: "workload-and-time" }
    : classifyTimeOnlyRisk(gapDays);

  return {
    ...risk,
    ...workload,
    gapDays,
    availableHours: Number(availableHours.toFixed(2)),
  };
}


function addDays(date, amount) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + amount));
  return value.toISOString().slice(0, 10);
}


/**
 * Single source of truth for the risk of an upcoming exam across all views.
 * The first exam uses remaining time; later exams use the exam-free interval
 * immediately before them. Cluster proximity never overrides workload analysis.
 */
export function analyzeExamSequenceRisk({
  appointment,
  appointments = [],
  subject,
  lectures = [],
  today = new Date().toISOString().slice(0, 10)
}) {
  if (!appointment?.id || !subject?.id) {
    return { level: "unknown", label: RISK_LABELS.unknown, basis: "unknown" };
  }
  const upcoming = appointments
    .filter((item) => isExamAppointment(item) && item.date >= today && !item.examOutcome)
    .slice()
    .sort((left, right) => left.date.localeCompare(right.date)
      || String(left.time || "").localeCompare(String(right.time || "")));
  const index = upcoming.findIndex((item) => item.id === appointment.id);
  if (index < 0) return { level: "unknown", label: RISK_LABELS.unknown, basis: "unknown" };
  const current = { ...appointment, kind: appointment.kind || (appointment.id?.endsWith(":practical-exam") ? "practicalExam" : "theoryExam") };
  const previous = upcoming[index - 1];
  if (previous) {
    const fromAppointment = { ...previous, kind: previous.kind || (previous.id?.endsWith(":practical-exam") ? "practicalExam" : "theoryExam") };
    return { ...analyzeExamInterval({ fromAppointment, toAppointment: current, toSubject: subject, lectures }), previousAppointment: previous };
  }
  return { ...analyzeExamRisk({ appointment: current, subject, lectures, today }), previousAppointment: null };
}

export const EXAM_CLUSTER_MAX_GAP_DAYS = 2;
export const EXAM_CLUSTER_PREPARATION_WINDOW_DAYS = 5;

function isExamAppointment(appointment) {
  return appointment && (appointment.kind === "theoryExam" || appointment.kind === "practicalExam"
    || appointment.id?.endsWith(":theoretical-exam") || appointment.id?.endsWith(":practical-exam"));
}

export function classifyTimeOnlyRisk(daysRemaining) {
  if (!Number.isFinite(daysRemaining) || daysRemaining < 0) {
    return { level: "unknown", label: RISK_LABELS.unknown, ratio: null, basis: "time" };
  }
  const level = daysRemaining <= 2 ? "critical"
    : daysRemaining <= 5 ? "high"
      : daysRemaining <= 10 ? "moderate" : "stable";
  return { level, label: RISK_LABELS[level], ratio: null, basis: "time" };
}

export function analyzeExamClusters(appointments = [], {
  today = new Date().toISOString().slice(0, 10),
  proximityDays = EXAM_CLUSTER_MAX_GAP_DAYS,
  preparationWindowDays = EXAM_CLUSTER_PREPARATION_WINDOW_DAYS
} = {}) {
  const upcoming = appointments
    .filter((item) => isExamAppointment(item) && item.date && !item.examOutcome && item.date >= today)
    .slice()
    .sort((left, right) => left.date.localeCompare(right.date));
  const groups = [];
  for (const appointment of upcoming) {
    const current = groups[groups.length - 1];
    if (!current || dateDifference(current.lastDate, appointment.date) > proximityDays) {
      groups.push({ firstDate: appointment.date, lastDate: appointment.date, appointments: [appointment] });
    } else {
      current.lastDate = appointment.date;
      current.appointments.push(appointment);
    }
  }
  return groups.filter((group) => group.appointments.length >= 2).map((group) => ({
    ...group,
    id: group.appointments.map((item) => item.id).join("|"),
    windowStart: addDays(group.firstDate, -preparationWindowDays),
    windowEnd: group.lastDate,
    level: "critical",
    label: RISK_LABELS.critical
  }));
}

export function getExamClusterForAppointment(appointment, clusters = []) {
  return clusters.find((cluster) => cluster.appointments.some((item) => item.id === appointment?.id)) || null;
}
