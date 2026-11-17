const MAX_CONTEXT_LECTURES = 120;
const MAX_DOCUMENT_CHARS = 18000;

function normalize(value = "") {
  return String(value).toLocaleLowerCase("ar")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreRecord(query, values) {
  const haystack = normalize(values.filter(Boolean).join(" "));
  const terms = normalize(query).split(" ").filter((term) => term.length > 2);
  if (!terms.length) return 0;
  return terms.reduce((score, term) => score + (haystack.includes(term) ? (haystack === term ? 4 : 1) : 0), 0);
}

function selectRelevant(records, query, getValues, limit = MAX_CONTEXT_LECTURES, fallback = true) {
  const ranked = records.map((record) => ({ record, score: scoreRecord(query, getValues(record)) }));
  const matches = ranked.filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  return (matches.length ? matches : fallback ? ranked : []).slice(0, limit).map((item) => item.record);
}

const LECTURE_ORDINALS = new Map([["الاول",1],["الاولى",1],["الثاني",2],["الثانيه",2],["الثالث",3],["الثالثه",3],["الرابع",4],["الرابعه",4],["الخامس",5],["الخامسه",5],["السادس",6],["السادسه",6],["السابع",7],["السابع",7],["الثامن",8],["الثامنه",8],["التاسع",9],["التاسعه",9],["العاشر",10],["العاشره",10]]);

function lectureOrdinal(question) {
  const q = normalize(question).replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
  const numeric = q.match(/(?:المحاضره|محاضره|lecture)\s*(\d{1,2})/i);
  if (numeric) return Number(numeric[1]);
  return [...LECTURE_ORDINALS.entries()].find(([word]) => q.split(" ").includes(normalize(word)))?.[1] || null;
}

function intentFor(question) {
  const q = normalize(question);
  return {
    exams: /امتحان|اختبار|موعد|اقرب|قاد/.test(q),
    lectures: /محاضر|راجع|متقن|درست|دراسه|حاله|محتوي|لخص|لخصلي|اشرح|استخرج|اسئله/.test(q),
    grades: /علام|درج|معدل|تقييم|نتيج/.test(q),
    documents: /ملف|pdf|لخص|تلخيص|اشرح|محتوي|داخل|استخرج|اسئله|اقرا|اقرأ/.test(q),
    broad: /تقدم|احصائ|كل|جميع|خطه/.test(q)
  };
}

export function buildRelevantAIContext({ question, state, conversation = [], documentContents = [], documentNotice = "" }) {
  const intent = intentFor(question);
  const subjectNames = new Map(state.subjects.map((subject) => [subject.id, subject.name]));
  const relevantSubjects = selectRelevant(
    state.subjects,
    question,
    (item) => [item.name, item.code, item.description],
    40
  );
  const matchedSubjectIds = new Set(state.subjects.filter((subject) => scoreRecord(question, [subject.name, subject.code, subject.description]) > 0).map((item) => item.id));
  const relevantSubjectIds = matchedSubjectIds.size ? matchedSubjectIds : new Set(state.subjects.map((item) => item.id));
  let selectedLectures = [];
  const ordinal = lectureOrdinal(question);
  if (ordinal) {
    const candidates = state.lectures.filter((item) => matchedSubjectIds.size
      ? matchedSubjectIds.has(item.subjectId)
      : state.subjects.length === 1);
    const sorted = [...candidates].sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    const numbered = sorted.find((item) => new RegExp("(^|\\D)" + ordinal + "(\\D|$)").test(normalize(item.title)));
    selectedLectures = numbered ? [numbered] : sorted[ordinal - 1] ? [sorted[ordinal - 1]] : [];
  } else if (intent.broad) selectedLectures = state.lectures.slice(0, MAX_CONTEXT_LECTURES);
  else if (/تحتاج مراجعه|راجع/.test(normalize(question))) selectedLectures = state.lectures.filter((item) => item.status === "needsReview");
  else if (/متقن/.test(normalize(question))) selectedLectures = state.lectures.filter((item) => item.status === "mastered");
  else if (/لم ابدا|ما درست|لسا ما|ما بلشت/.test(normalize(question))) selectedLectures = state.lectures.filter((item) => item.status === "notStarted");
  else if (intent.lectures || intent.documents) selectedLectures = selectRelevant(state.lectures, question, (item) => [
    item.title, subjectNames.get(item.subjectId), item.type, item.source, item.status
  ], MAX_CONTEXT_LECTURES, false);
  const lectures = selectedLectures.map((lecture) => ({
      id: lecture.id,
      subjectId: lecture.subjectId,
      subject: subjectNames.get(lecture.subjectId) || "مادة غير معروفة",
      title: lecture.title,
      type: lecture.type === "practical" ? "عملي" : "نظري",
      source: lecture.source === "library" ? "المكتبات" : "الدكتور",
      statusId: lecture.status,
      status: lecture.status === "mastered" ? "متقن" : lecture.status === "needsReview" ? "تحتاج مراجعة" : "لم أبدأ"
    }));
  const exams = intent.exams || intent.broad
    ? state.appointments.filter((item) => item.kind === "theoryExam" || item.kind === "practicalExam"
      || item.id?.endsWith(":theoretical-exam") || item.id?.endsWith(":practical-exam"))
      .filter((item) => !relevantSubjects.length || relevantSubjectIds.has(item.subjectId))
      .slice(0, 60)
      .map((item) => ({
        id: item.id, subjectId: item.subjectId,
        subject: subjectNames.get(item.subjectId) || "مادة غير معروفة",
        kind: item.kind || (item.id.endsWith(":theoretical-exam") ? "theoryExam" : "practicalExam"),
        title: item.title, date: item.date || "", time: item.time || "",
        location: item.location || "", details: item.details || ""
      }))
    : [];
  const subjects = intent.grades || intent.broad || !intent.exams && !intent.lectures
    ? relevantSubjects.map((subject) => ({
      id: subject.id, name: subject.name, code: subject.code || "",
      description: subject.description || "",
      theoryGrade: subject.theoryGrade ?? null,
      practicalGrade: subject.practicalGrade ?? null
    }))
    : relevantSubjects.map(({ id, name }) => ({ id, name }));
  const statusCounts = Object.fromEntries(["notStarted", "needsReview", "mastered"].map((status) => [
    status, state.lectures.filter((lecture) => lecture.status === status).length
  ]));
  const docs = documentContents.map((document) => ({
    lectureId: document.lectureId,
    lectureTitle: document.lectureTitle,
    subject: document.subject,
    fileName: document.fileName,
    text: String(document.text || "").slice(0, MAX_DOCUMENT_CHARS),
    truncated: document.truncated === true
  }));
  return {
    generatedAt: new Date().toISOString(),
    scope: {
      intent: Object.entries(intent).filter(([, enabled]) => enabled).map(([key]) => key),
      note: "هذه بيانات مختارة حسب السؤال وليست قاعدة البيانات كاملة. لا تستنتج معلومات غير موجودة."
    },
    statistics: {
      grades: state.grades.length,
      subjects: state.subjects.length,
      lectures: state.lectures.length,
      lectureStatuses: statusCounts,
      completedPercent: state.lectures.length ? Math.round(statusCounts.mastered / state.lectures.length * 100) : 0,
      exams: state.appointments.filter((item) => item.date && (item.kind === "theoryExam" || item.kind === "practicalExam" || item.id?.endsWith(":theoretical-exam") || item.id?.endsWith(":practical-exam"))).length
    },
    subjects,
    lectures,
    grades: intent.grades || intent.broad ? state.grades.filter((grade) => !relevantSubjectIds.size || relevantSubjectIds.has(grade.subjectId)).slice(0, 80).map((grade) => ({ id: grade.id, subjectId: grade.subjectId, subject: subjectNames.get(grade.subjectId) || "مادة غير معروفة", name: grade.name, score: grade.score, maxScore: grade.maxScore, weight: grade.weight })) : [],
    exams,
    documentContents: docs,
    documentNotice: String(documentNotice || "").slice(0, 500),
    conversation: conversation.slice(-10).map(({ role, text }) => ({ role, text: String(text).slice(0, 1400) }))
  };
}
