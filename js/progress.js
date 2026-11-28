export const LECTURE_STATUSES = [
  { id: "notStarted", label: "لم أبدأ", color: "status-not-started" },
  { id: "needsReview", label: "تحتاج مراجعة", color: "status-needs-review" },
  { id: "mastered", label: "متقن", color: "status-mastered" }
];

export const LECTURE_TYPES = [
  { id: "theory", label: "نظرية" },
  { id: "practical", label: "عملية" }
];

function isProgressLecture(lecture) {
  return !(lecture.type === "theory" && lecture.source === "library");
}

export function getSubjectLectures(subjectId, lectures) {
  const subjectLectures = lectures
    .map((lecture, index) => ({ lecture, index }))
    .filter(({ lecture }) => lecture.subjectId === subjectId);
  const hasCreationTimes = subjectLectures.every(({ lecture }) => Number.isFinite(Date.parse(lecture.createdAt)));
  if (hasCreationTimes) {
    subjectLectures.sort((left, right) => Date.parse(left.lecture.createdAt) - Date.parse(right.lecture.createdAt)
      || left.index - right.index);
  }
  return subjectLectures.map(({ lecture }) => lecture);
}

export function getLectureCounts(lectures) {
  const countedLectures = lectures.filter(isProgressLecture);
  return LECTURE_STATUSES.reduce((counts, status) => {
    counts[status.id] = countedLectures.filter((lecture) => lecture.status === status.id).length;
    return counts;
  }, {});
}

export function getSubjectProgress(subjectId, lectures) {
  const subjectLectures = getSubjectLectures(subjectId, lectures).filter(isProgressLecture);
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
  const countedLectures = lectures.filter(isProgressLecture);
  const mastered = countedLectures.filter((lecture) => lecture.status === "mastered").length;
  const total = countedLectures.length;
  return { mastered, total, percent: total ? Math.round((mastered / total) * 100) : 0 };
}

export function getNextLectureStatus(currentStatus) {
  const index = LECTURE_STATUSES.findIndex((status) => status.id === currentStatus);
  return LECTURE_STATUSES[(index + 1) % LECTURE_STATUSES.length];
}
