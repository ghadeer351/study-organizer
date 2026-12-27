import test from "node:test";
import assert from "node:assert/strict";
import { readFormRecord } from "../js/validation.js";

function gradeForm({ name = "اختبار", category = "theory", score = "18", maxScore = "20", weight = "40" } = {}) {
  const data = new FormData();
  data.set("name", name);
  data.set("category", category);
  data.set("score", score);
  data.set("maxScore", maxScore);
  data.set("weight", weight);
  return data;
}

test("grade validation keeps subject assessment category and non-100 maximum", () => {
  const grade = readFormRecord(gradeForm({ category: "practical", score: "7", maxScore: "10" }), "grade");
  assert.equal(grade.category, "practical");
  assert.equal(grade.score, 7);
  assert.equal(grade.maxScore, 10);
  assert.equal(grade.weight, 40);
  assert.ok(grade.id);
});

test("grade validation accepts all supported assessment categories", () => {
  for (const category of ["theory", "practical", "oral", "coursework", "assignment"]) {
    assert.equal(readFormRecord(gradeForm({ category }), "grade").category, category);
  }
});

test("grade validation rejects a score above its maximum", () => {
  assert.throws(
    () => readFormRecord(gradeForm({ score: "21", maxScore: "20" }), "grade"),
    /تحقق من الدرجات/
  );
});

test("grade validation rejects an unknown category", () => {
  assert.throws(
    () => readFormRecord(gradeForm({ category: "unknown" }), "grade"),
    /اختر نوع تقييم صالحاً/
  );
});


test("subject validation stores difficulty and an average lecture duration", () => {
  const data = new FormData();
  data.set("name", "تحليل 3");
  data.set("description", "");
  data.set("code", "AN3");
  data.set("difficulty", "hard");
  data.set("lectureDurationHours", "1.5");
  const subject = readFormRecord(data, "subject");
  assert.equal(subject.difficulty, "hard");
  assert.equal(subject.lectureDurationHours, 1.5);
});

test("subject validation rejects invalid difficulty and lecture duration", () => {
  const invalidDifficulty = new FormData();
  invalidDifficulty.set("name", "مادة");
  invalidDifficulty.set("difficulty", "extreme");
  assert.throws(() => readFormRecord(invalidDifficulty, "subject"), /مستوى صعوبة صالح/);

  const invalidDuration = new FormData();
  invalidDuration.set("name", "مادة");
  invalidDuration.set("lectureDurationHours", "0");
  assert.throws(() => readFormRecord(invalidDuration, "subject"), /متوسطاً صحيحاً/);
});
