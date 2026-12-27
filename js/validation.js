import { LECTURE_STATUSES, LECTURE_TYPES } from "./progress.js";

const STATUS_IDS = new Set(LECTURE_STATUSES.map((status) => status.id));
const TYPE_IDS = new Set(LECTURE_TYPES.map((type) => type.id));

function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function value(data, key) {
  return String(data.get(key) || "").trim();
}

function invalid(message, field) {
  const error = new Error(message);
  error.field = field;
  throw error;
}

function validateText(text, label, maxLength, required = true) {
  if (required && !text) invalid(`هذا الحقل مطلوب. أدخل ${label}.`, "name");
  if (text.length > maxLength) {
    const field = label === "الوصف" ? "description" : label === "رمز المادة" ? "code" : "name";
    invalid(`يجب ألا يتجاوز ${label} ${maxLength} حرفاً.`, field);
  }
}

export function readFormRecord(data, type, existingRecord) {
  const name = value(data, "name");
  const id = existingRecord?.id || makeId();
  const nameLabel = type === "lecture" ? "عنوان المحاضرة" : type === "subject" ? "اسم المادة" : "اسم التقييم";
  validateText(name, nameLabel, type === "lecture" ? 120 : 100, type !== "lecture" || Boolean(existingRecord));

  if (type === "subject") {
    const description = value(data, "description");
    const code = value(data, "code");
    const difficulty = value(data, "difficulty") || "medium";
    const lectureDurationValue = value(data, "lectureDurationHours") || "1";
    const lectureDurationHours = Number(lectureDurationValue);
    validateText(description, "الوصف", 300, false);
    validateText(code, "رمز المادة", 30, false);
    if (!["easy", "medium", "hard"].includes(difficulty)) invalid("اختر مستوى صعوبة صالحاً للمادة.", "difficulty");
    if (!Number.isFinite(lectureDurationHours) || lectureDurationHours < 0.25 || lectureDurationHours > 8) invalid("أدخل متوسطاً صحيحاً لوقت المحاضرة بين ربع ساعة و٨ ساعات.", "lectureDurationHours");
    return { id, name, description, code, difficulty, lectureDurationHours };
  }

  if (type === "lecture") {
    const lectureType = value(data, "type");
    const source = value(data, "source") || "doctor";
    const status = value(data, "status");
    const description = value(data, "description");
    if (!TYPE_IDS.has(lectureType)) invalid("اختر نوع المحاضرة.", "type");
    if (!["doctor", "library"].includes(source)) invalid("اختر مصدراً صالحاً للمحاضرة.", "source");
    if (!STATUS_IDS.has(status)) invalid("اختر حالة دراسة صالحة.", "status");
    if (description.length > 500) invalid("يجب ألا تتجاوز الملاحظات ٥٠٠ حرف.", "description");
    return { id, title: name, type: lectureType, source, status, description };
  }

  const scoreValue = value(data, "score");
  const maxScoreValue = value(data, "maxScore");
  const weightValue = value(data, "weight");
  if (!scoreValue) invalid("أدخل الدرجة المحصّلة.", "score");
  if (!maxScoreValue) invalid("أدخل الدرجة القصوى.", "maxScore");
  if (!weightValue) invalid("أدخل وزن التقييم.", "weight");
  const score = Number(scoreValue);
  const maxScore = Number(maxScoreValue);
  const weight = Number(weightValue);
  if (!Number.isFinite(score) || !Number.isFinite(maxScore) || !Number.isFinite(weight)
    || maxScore <= 0 || score < 0 || score > maxScore || weight < 0 || weight > 100) {
    invalid("تحقق من الدرجات: الدرجة من ٠ إلى الدرجة القصوى، والوزن من ٠ إلى ١٠٠٪.", "score");
  }
  const category = value(data, "category") || "theory";
  if (!["theory", "practical", "oral", "coursework", "assignment"].includes(category)) invalid("اختر نوع تقييم صالحاً.", "category");
  return { id, name, category, score, maxScore, weight };
}
