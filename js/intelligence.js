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
  const dailyStudyHours = Number(preferences.dailyStudyHours) || DEFAULT_PLANNING_PREFERENCES.dailyStudyHours;
  const availableHours = daysRemaining * dailyStudyHours;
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
  const dailyStudyHours = Number(preferences.dailyStudyHours) || DEFAULT_PLANNING_PREFERENCES.dailyStudyHours;
  const availableHours = gapDays * dailyStudyHours;
  const risk = classifyAcademicRisk(workload.requiredHours, availableHours, workload.lectureCount > 0);

  return {
    ...risk,
    ...workload,
    gapDays,
    availableHours: Number(availableHours.toFixed(2)),
    recommendation: recommendationFor(risk.level)
  };
}
