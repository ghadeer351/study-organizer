import test from "node:test";
import assert from "node:assert/strict";
import { buildRelevantAIContext } from "../js/ai/context-manager.js";

const state = {
  subjects: [
    { id: "db", name: "قواعد البيانات", theoryGrade: 80 },
    { id: "algo", name: "الخوارزميات" }
  ],
  lectures: [
    { id: "l1", subjectId: "db", title: "المفاتيح", type: "theory", source: "doctor", status: "needsReview" },
    { id: "l2", subjectId: "db", title: "الفهارس", type: "theory", source: "doctor", status: "mastered" },
    { id: "l3", subjectId: "algo", title: "التعقيد", type: "practical", source: "library", status: "notStarted" }
  ],
  grades: [
    { id: "g1", subjectId: "db", name: "اختبار قصير", score: 8, maxScore: 10, weight: 10 }
  ],
  appointments: [
    { id: "e1", subjectId: "db", kind: "theoryExam", title: "الامتحان النظري", date: "2026-12-10" },
    { id: "e2", subjectId: "algo", kind: "practicalExam", title: "الامتحان العملي", date: "2026-12-15" }
  ]
};

test("review question selects only lectures that need review", () => {
  const context = buildRelevantAIContext({ question: "ما المحاضرات التي تحتاج إلى مراجعة؟", state });
  assert.deepEqual(context.lectures.map((item) => item.id), ["l1"]);
});

test("exam question without a subject keeps exams from all subjects", () => {
  const context = buildRelevantAIContext({ question: "ما أقرب امتحان لدي؟", state });
  assert.equal(context.exams.length, 2);
});

test("grade question includes assessment records", () => {
  const context = buildRelevantAIContext({ question: "ما علامتي في قواعد البيانات؟", state });
  assert.equal(context.grades.length, 1);
  assert.equal(context.grades[0].name, "اختبار قصير");
});

test("ordinal lecture references resolve inside the named subject", () => {
  const context = buildRelevantAIContext({
    question: "غيّر حالة المحاضرة الثانية في قواعد البيانات إلى متقنة",
    state
  });
  assert.deepEqual(context.lectures.map((item) => item.id), ["l2"]);
});

test("recent conversation and extracted document text are included", () => {
  const context = buildRelevantAIContext({
    question: "لخص المحاضرة",
    state,
    conversation: [{ role: "user", text: "كنا نحكي عن قواعد البيانات" }],
    documentContents: [{ lectureId: "l1", lectureTitle: "المفاتيح", subject: "قواعد البيانات", fileName: "keys.pdf", text: "Primary key uniquely identifies a row." }]
  });
  assert.equal(context.conversation.length, 1);
  assert.match(context.documentContents[0].text, /Primary key/);
});
