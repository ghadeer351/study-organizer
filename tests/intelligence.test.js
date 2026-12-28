import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeExamInterval,
  analyzeExamSequenceRisk,
  analyzeExamRisk,
  calculateLectureWorkload,
  classifyAcademicRisk,
  classifyTimeOnlyRisk,
  analyzeExamClusters,
  getExamClusterForAppointment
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
    today: "2027-01-01"
  });

  assert.equal(result.daysRemaining, 4);
  assert.equal(result.lectureCount, 3);
  assert.equal(result.requiredHours, 1.35);
  assert.equal(result.availableHours, 24);
  assert.equal(result.level, "stable");
});

test("interval analysis excludes the exam days and evaluates the following exam", () => {
  const result = analyzeExamInterval({
    fromAppointment: { kind: "theoryExam", date: "2027-01-01" },
    toAppointment: { kind: "practicalExam", date: "2027-01-04" },
    toSubject: { id: "math", difficulty: "medium" },
    lectures,
  });

  assert.equal(result.gapDays, 2);
  assert.equal(result.lectureCount, 1);
  assert.equal(result.availableHours, 12);
  assert.equal(result.level, "stable");
});


test("missing lecture tracking falls back to a time-only risk estimate", () => {
  const result = analyzeExamRisk({ appointment: { kind: "theoryExam", date: "2027-01-04" }, subject: { id: "empty" }, lectures: [], today: "2027-01-01" });
  assert.equal(result.level, "high");
  assert.equal(result.basis, "time");
});

test("time-only risk uses clear remaining-day bands", () => {
  assert.equal(classifyTimeOnlyRisk(2).level, "critical");
  assert.equal(classifyTimeOnlyRisk(5).level, "high");
  assert.equal(classifyTimeOnlyRisk(10).level, "moderate");
  assert.equal(classifyTimeOnlyRisk(11).level, "stable");
});

test("exam clusters include a five-day preparation window before close exam groups", () => {
  const exams = [
    { id: "a", kind: "theoryExam", date: "2027-01-25" },
    { id: "b", kind: "theoryExam", date: "2027-01-31" },
    { id: "c", kind: "practicalExam", date: "2027-02-01" },
    { id: "d", kind: "theoryExam", date: "2027-02-05" }
  ];
  const clusters = analyzeExamClusters(exams, { today: "2027-01-01" });
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].windowStart, "2027-01-26");
  assert.equal(clusters[0].lastDate, "2027-02-01");
  assert.equal(getExamClusterForAppointment(exams[2], clusters).level, "critical");
  assert.equal(getExamClusterForAppointment(exams[0], clusters), null);
});


test("interval risk falls back to the available gap when workload data is missing", () => {
  const result = analyzeExamInterval({
    fromAppointment: { kind: "theoryExam", date: "2027-01-01" },
    toAppointment: { kind: "theoryExam", date: "2027-01-03" },
    toSubject: { id: "empty" },
    lectures: []
  });
  assert.equal(result.gapDays, 1);
  assert.equal(result.level, "critical");
  assert.equal(result.basis, "time");
});

test("sequence risk uses the same workload-aware interval classification across views", () => {
  const first = { id: "first", kind: "theoryExam", date: "2027-01-01" };
  const target = { id: "analysis-3", kind: "theoryExam", date: "2027-01-08" };
  const result = analyzeExamSequenceRisk({
    appointment: target,
    appointments: [first, target],
    subject: { id: "analysis-3", difficulty: "medium" },
    lectures: [],
    today: "2027-01-01"
  });
  assert.equal(result.gapDays, 6);
  assert.equal(result.level, "moderate");
  assert.equal(result.basis, "time");
  assert.equal(result.previousAppointment.id, "first");
});

test("tracked workload prevents a close exam cluster from forcing a critical sequence risk", () => {
  const first = { id: "first", kind: "theoryExam", date: "2027-01-01" };
  const target = { id: "analysis-3", kind: "theoryExam", date: "2027-01-04" };
  const result = analyzeExamSequenceRisk({
    appointment: target,
    appointments: [first, target],
    subject: { id: "analysis-3", difficulty: "hard" },
    lectures: [{ id: "lecture", subjectId: "analysis-3", type: "theory", status: "notStarted" }],
    today: "2027-01-01"
  });
  assert.equal(result.level, "stable");
  assert.equal(result.basis, "workload-and-time");
});
