import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeExamInterval,
  analyzeExamRisk,
  calculateLectureWorkload,
  classifyAcademicRisk
} from "../js/intelligence.js";

const lectures = [
  { id: "1", subjectId: "math", type: "theory", status: "notStarted" },
  { id: "2", subjectId: "math", type: "theory", status: "needsReview" },
  { id: "3", subjectId: "math", type: "theory", status: "mastered" },
  { id: "4", subjectId: "math", type: "practical", status: "notStarted" },
  { id: "5", subjectId: "math", type: "theory", status: "notStarted", source: "library" }
];

test("workload counts only tracked lectures and gives review work a smaller weight", () => {
  const result = calculateLectureWorkload({
    subjectId: "math",
    lectures,
    lectureType: "theory",
    lectureDurationHours: 2
  });

  assert.equal(result.lectureCount, 3);
  assert.deepEqual(result.counts, { notStarted: 1, needsReview: 1, mastered: 1 });
  assert.equal(result.weightedLectures, 1.35);
  assert.equal(result.requiredHours, 2.7);
});

test("difficulty increases or decreases estimated workload", () => {
  const easy = calculateLectureWorkload({ subjectId: "math", lectures, difficulty: "easy" });
  const hard = calculateLectureWorkload({ subjectId: "math", lectures, difficulty: "hard" });
  assert.ok(hard.requiredHours > easy.requiredHours);
});

test("risk classification compares required hours with available hours", () => {
  assert.equal(classifyAcademicRisk(9, 6).level, "critical");
  assert.equal(classifyAcademicRisk(5, 6).level, "high");
  assert.equal(classifyAcademicRisk(3, 6).level, "moderate");
  assert.equal(classifyAcademicRisk(2, 6).level, "stable");
  assert.equal(classifyAcademicRisk(2, 0).level, "critical");
});

test("exam risk uses only lectures belonging to the exam type", () => {
  const result = analyzeExamRisk({
    appointment: { kind: "theoryExam", date: "2027-01-05" },
    subject: { id: "math", difficulty: "medium" },
    lectures,
    preferences: { dailyStudyHours: 2, lectureDurationHours: 1 },
    today: "2027-01-01"
  });

  assert.equal(result.daysRemaining, 4);
  assert.equal(result.lectureCount, 3);
  assert.equal(result.requiredHours, 1.35);
  assert.equal(result.availableHours, 8);
  assert.equal(result.level, "stable");
});

test("interval analysis excludes the exam days and evaluates the following exam", () => {
  const result = analyzeExamInterval({
    fromAppointment: { kind: "theoryExam", date: "2027-01-01" },
    toAppointment: { kind: "practicalExam", date: "2027-01-04" },
    toSubject: { id: "math", difficulty: "medium" },
    lectures,
    preferences: { dailyStudyHours: 2, lectureDurationHours: 1 }
  });

  assert.equal(result.gapDays, 2);
  assert.equal(result.lectureCount, 1);
  assert.equal(result.availableHours, 4);
  assert.equal(result.level, "stable");
});


test("exam risk reflects manually adjusted daily study hours", () => {
  const result = analyzeExamRisk({
    appointment: { kind: "theoryExam", date: "2027-01-05" },
    subject: { id: "math", difficulty: "medium", lectureDurationHours: 1 },
    lectures,
    preferences: {
      dailyStudyHours: 4,
      dailyHoursByDate: { "2027-01-01": 1, "2027-01-02": 2 }
    },
    today: "2027-01-01"
  });
  assert.equal(result.availableHours, 11);
});
