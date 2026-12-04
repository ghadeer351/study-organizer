export const LECTURE_STATUSES = [
  { id: "notStarted", label: "لم أبدأ", color: "status-not-started" },
  { id: "needsReview", label: "تحتاج مراجعة", color: "status-needs-review" },
  { id: "mastered", label: "متقن", color: "status-mastered" }
];

export const LECTURE_TYPES = [
  { id: "theory", label: "نظرية" },
  { id: "practical", label: "عملية" }
];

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
  return LECTURE_STATUSES.reduce((counts, status) => {
    counts[status.id] = lectures.filter((lecture) => lecture.status === status.id).length;
    return counts;
  }, {});
}

const LECTURE_SECTION_KEYS = [
  { id: "doctor-theory", source: "doctor", type: "theory", label: "محاضرات نظرية" },
  { id: "doctor-practical", source: "doctor", type: "practical", label: "محاضرات عملية" },
  { id: "library-theory", source: "library", type: "theory", label: "نظرية مكتبات" },
  { id: "library-practical", source: "library", type: "practical", label: "عملية مكتبات" }
];

function getSectionProgress(subjectLectures) {
  return LECTURE_SECTION_KEYS.reduce((sections, section) => {
    const matching = subjectLectures.filter((lecture) =>
      lecture.type === section.type
      && (lecture.source === "library" ? "library" : "doctor") === section.source
    );
    const mastered = matching.filter((lecture) => lecture.status === "mastered").length;
    sections[section.id] = {
      label: section.label,
      total: matching.length,
      mastered,
      percent: matching.length ? Math.round((mastered / matching.length) * 100) : 0
    };
    return sections;
  }, {});
}

export function getSubjectProgress(subjectId, lectures) {
  const subjectLectures = getSubjectLectures(subjectId, lectures);
  const mastered = subjectLectures.filter((lecture) => lecture.status === "mastered").length;
  const total = subjectLectures.length;
  const sections = getSectionProgress(subjectLectures);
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
    sections,
    mastered,
    percent: total ? Math.round((mastered / total) * 100) : 0,
    counts: getLectureCounts(subjectLectures)
  };
}

export function getOverallProgress(lectures) {
  const mastered = lectures.filter((lecture) => lecture.status === "mastered").length;
  const total = lectures.length;
  return {
    mastered,
    total,
    percent: total ? Math.round((mastered / total) * 100) : 0,
    sections: getSectionProgress(lectures)
  };
}

export function getNextLectureStatus(currentStatus) {
  const index = LECTURE_STATUSES.findIndex((status) => status.id === currentStatus);
  return LECTURE_STATUSES[(index + 1) % LECTURE_STATUSES.length];
}
