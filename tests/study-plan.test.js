import test from "node:test";
import assert from "node:assert/strict";
import { generateStudyPlan } from "../js/intelligence.js";

const subjects = [
  { id: "s1", name: "تحليل", difficulty: "hard", lectureDurationHours: 2 },
  { id: "s2", name: "نظم", difficulty: "easy", lectureDurationHours: 1 }
];
const lectures = [
  { id: "l1", subjectId: "s1", title: "محاضرة 1", type: "theory", status: "notStarted" },
  { id: "l2", subjectId: "s1", title: "محاضرة 2", type: "theory", status: "needsReview" },
  { id: "l3", subjectId: "s1", title: "محاضرة 3", type: "theory", status: "mastered" },
  { id: "l4", subjectId: "s2", title: "محاضرة 1", type: "theory", status: "notStarted" }
];
const appointments = [
  { id: "e1", subjectId: "s1", kind: "theoryExam", date: "2027-01-03" },
  { id: "e2", subjectId: "s2", kind: "theoryExam", date: "2027-01-05" }
];

test("study plan prioritizes the nearest exam and skips mastered lectures", () => {
  const plan = generateStudyPlan({
    appointments,
    subjects,
    lectures,
    preferences: { dailyStudyHours: 4 },
    today: "2027-01-01"
  });
  assert.equal(plan.days.length, 2);
  assert.ok(plan.days[0].tasks.some((task) => task.lectureId === "l1"));
  assert.ok(!plan.days.some((day) => day.tasks.some((task) => task.lectureId === "l3")));
  assert.equal(plan.totalHours, 4.23);
});

test("daily hour overrides are applied and excess workload is reported", () => {
  const plan = generateStudyPlan({
    appointments,
    subjects,
    lectures,
    preferences: { dailyStudyHours: 1, dailyHoursByDate: { "2027-01-01": 0.5 } },
    today: "2027-01-01"
  });
  assert.equal(plan.days[0].capacityHours, 0.5);
  assert.ok(plan.unscheduledTasks.length > 0);
});

test("no exam day is used as a study day", () => {
  const plan = generateStudyPlan({
    appointments: [{ id: "e", subjectId: "s1", kind: "theoryExam", date: "2027-01-01" }],
    subjects,
    lectures,
    preferences: { dailyStudyHours: 4 },
    today: "2027-01-01"
  });
  assert.equal(plan.days.length, 0);
  assert.ok(plan.unscheduledTasks.length > 0);
});


test("interval plan only includes the next exam and dates inside that gap", () => {
  const plan = generateStudyPlan({
    appointments,
    subjects,
    lectures,
    preferences: { dailyStudyHours: 4 },
    today: "2027-01-01",
    fromDate: "2027-01-04",
    throughDate: "2027-01-05",
    examIds: ["e2"]
  });
  assert.equal(plan.days.length, 1);
  assert.equal(plan.days[0].date, "2027-01-04");
  assert.ok(plan.days[0].tasks.every((task) => task.examId === "e2"));
  assert.ok(plan.days[0].tasks.every((task) => task.subjectId === "s2"));
});

test("manual lecture assignment keeps a task on the chosen day", () => {
  const taskId = "e1:l1";
  const plan = generateStudyPlan({
    appointments,
    subjects,
    lectures,
    preferences: { dailyStudyHours: 4, taskDays: { [taskId]: "2027-01-02" } },
    today: "2027-01-01"
  });
  const occurrences = plan.days.flatMap((day) => day.tasks
    .filter((task) => task.id === taskId)
    .map(() => day.date));
  assert.ok(occurrences.length > 0);
  assert.ok(occurrences.every((date) => date === "2027-01-02"));
});
