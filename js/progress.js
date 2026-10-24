export const LECTURE_STATUSES = [
  { id: "notStarted", label: "لم أبدأ", color: "status-not-started" },
  { id: "inProgress", label: "قيد الدراسة", color: "status-in-progress" },
  { id: "needsReview", label: "تحتاج مراجعة", color: "status-needs-review" },
  { id: "mastered", label: "متقن وجاهز للامتحان", color: "status-mastered" }
];

export const LECTURE_TYPES = [
  { id: "theory", label: "نظرية" },
  { id: "practical", label: "عملية" }
];

export function getSubjectLectures(subjectId, lectures) {
  return lectures.filter((lecture) => lecture.subjectId === subjectId);
}

export function getLectureCounts(lectures) {
  return LECTURE_STATUSES.reduce((counts, status) => {
    counts[status.id] = lectures.filter((lecture) => lecture.status === status.id).length;
    return counts;
  }, {});
}

export function getSubjectProgress(subjectId, lectures) {
  const subjectLectures = getSubjectLectures(subjectId, lectures);
  const mastered = subjectLectures.filter((lecture) => lecture.status === "mastered").length;
  const total = subjectLectures.length;
  const theoryLectures = subjectLectures.filter((lecture) => lecture.type === "theory");
  const practicalLectures = subjectLectures.filter((lecture) => lecture.type === "practical");
  const theoryMastered = theoryLectures.filter((lecture) => lecture.status === "mastered").length;
  const practicalMastered = practicalLectures.filter((lecture) => lecture.status === "mastered").length;
  return {
    total,
    theory: theoryLectures.length,
    theoryMastered,
    theoryPercent: theoryLectures.length ? Math.round((theoryMastered / theoryLectures.length) * 100) : 0,
    practical: practicalLectures.length,
    practicalMastered,
    practicalPercent: practicalLectures.length ? Math.round((practicalMastered / practicalLectures.length) * 100) : 0,
    mastered,
    percent: total ? Math.round((mastered / total) * 100) : 0,
    counts: getLectureCounts(subjectLectures)
  };
}

export function getOverallProgress(lectures) {
  const mastered = lectures.filter((lecture) => lecture.status === "mastered").length;
  const total = lectures.length;
  return { mastered, total, percent: total ? Math.round((mastered / total) * 100) : 0 };
}

export function getNextLectureStatus(currentStatus) {
  const index = LECTURE_STATUSES.findIndex((status) => status.id === currentStatus);
  return LECTURE_STATUSES[(index + 1) % LECTURE_STATUSES.length];
}
