import { getLectureAttachment, getLectureContent, saveLectureContent } from "../storage.js";
import { extractPdfText } from "./pdf-extractor.js";

const ORDINALS = new Map([
  ["الاول",1],["الاولى",1],["اول",1],["اولى",1],["الثاني",2],["الثانيه",2],["ثاني",2],["ثانيه",2],
  ["الثالث",3],["الثالثه",3],["ثالث",3],["ثالثه",3],["الرابع",4],["الرابعه",4],["رابع",4],["رابعه",4],
  ["الخامس",5],["الخامسه",5],["خامس",5],["خامسه",5],["السادس",6],["السادسه",6],["سابع",7],["السابع",7],
  ["الثامن",8],["الثامنه",8],["التاسع",9],["التاسعه",9],["العاشر",10],["العاشره",10]
]);

function normalize(value = "") {
  return String(value).toLocaleLowerCase("ar").replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function isDocumentQuestion(question) {
  return /لخص|تلخيص|اشرح|فسر|محتو|داخل|استخرج|اسئله|اسئلة|اقرا|اقرأ|حسب الملف|من الملف|في الملف|summarize|summary|explain|extract|from pdf/i.test(normalize(question));
}

function selectLectures(question, state) {
  const q = normalize(question);
  const matchedSubjects = state.subjects.filter((subject) => normalize(subject.name).split(" ").some((word) => word.length > 2 && q.includes(word)));
  let candidates = state.lectures.filter((lecture) => !matchedSubjects.length || matchedSubjects.some((subject) => subject.id === lecture.subjectId));
  const ordinal = [...ORDINALS.entries()].find(([word]) => q.split(" ").includes(normalize(word)))?.[1];
  const numberMatch = q.match(/(?:المحاضره|محاضره|lecture)\s*(\d{1,2})/i);
  const number = numberMatch ? Number(numberMatch[1]) : ordinal;
  if (number && !matchedSubjects.length && state.subjects.length > 1) return [];
  if (number && candidates.length) {
    const sorted = [...candidates].sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    const numbered = sorted.find((lecture) => new RegExp(`(?:^|\\D)${number}(?:\\D|$)`).test(normalize(lecture.title)));
    return numbered ? [numbered] : sorted[number - 1] ? [sorted[number - 1]] : [];
  }
  const scored = candidates.map((lecture) => {
    const haystack = normalize(`${lecture.title} ${state.subjects.find((s) => s.id === lecture.subjectId)?.name || ""}`);
    const score = q.split(" ").filter((word) => word.length > 2 && haystack.includes(word)).length;
    return { lecture, score };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, 2).map((item) => item.lecture);
}

function selectRelevantText(text, question, maxLength = 16000) {
  const paragraphs = String(text).split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const terms = normalize(question).split(" ").filter((term) => term.length > 2);
  const ranked = paragraphs.map((paragraph, index) => ({
    paragraph, index,
    score: terms.reduce((sum, term) => sum + (normalize(paragraph).includes(term) ? 1 : 0), 0)
  }));
  const chosen = ranked.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  const source = chosen.length ? chosen : ranked.slice(0, 8);
  let output = "";
  for (const item of source) {
    const next = `

${item.paragraph}`;
    if (output.length + next.length > maxLength) continue;
    output += next;
  }
  return output.trim().slice(0, maxLength);
}

async function hashText(value) {
  if (!globalThis.crypto?.subtle) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function getRelevantLectureDocuments(question, state) {
  if (!isDocumentQuestion(question)) return [];
  const lectures = selectLectures(question, state);
  const results = [];
  for (const lecture of lectures) {
    const attachmentMeta = state.attachments.find((item) => item.lectureId === lecture.id);
    if (!attachmentMeta || !/\.(pdf|txt|md|csv|json|xml)$/i.test(attachmentMeta.fileName || "")) continue;
    let cached = await getLectureContent(lecture.id);
    const attachment = await getLectureAttachment(lecture.id);
    if (!attachment?.blob) continue;
    const file = attachment.blob;
    if (!cached || cached.fileName !== attachment.fileName || cached.sourceSize !== file.size) {
      if (!/\.pdf$/i.test(attachment.fileName || "") && file.size > 5 * 1024 * 1024) throw new Error("حجم الملف النصي أكبر من حد المعالجة الآمن (5 ميغابايت).");
      const extracted = /\.pdf$/i.test(attachment.fileName || "")
        ? await extractPdfText(file)
        : { text: (await file.text()).slice(0, 800000), pagesExtracted: 0, totalPages: 0, truncated: file.size > 800000 };
      const contentHash = await hashText(extracted.text);
      await saveLectureContent({
        lectureId: lecture.id,
        subjectId: lecture.subjectId,
        fileName: attachment.fileName,
        sourceSize: file.size,
        text: extracted.text,
        pagesExtracted: extracted.pagesExtracted,
        totalPages: extracted.totalPages,
        truncated: extracted.truncated,
        contentHash
      });
      cached = { ...extracted, text: extracted.text, fileName: attachment.fileName, sourceSize: file.size };
    }
    const subject = state.subjects.find((item) => item.id === lecture.subjectId);
    results.push({
      lectureId: lecture.id,
      lectureTitle: lecture.title,
      subject: subject?.name || "مادة غير معروفة",
      fileName: attachment.fileName,
      text: selectRelevantText(cached.text, question)
    });
  }
  return results;
}
