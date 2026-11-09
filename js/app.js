import {
  addGrade,
  addLecture,
  addSubject,
  deleteGrade,
  deleteLecture,
  deleteSubject,
  getGrades,
  getLectureAttachment,
  getLectureAttachments,
  getLectures,
  getLegacyRecords,
  getSetting,
  getSubjectCourseAttachment,
  getSubjectCourseAttachments,
  getSubjects,
  openDatabase,
  setSubjectCourseAttachment,
  setSetting,
  updateGrade,
  updateLecture,
  updateSubject
} from "./storage.js";
import {
  getLectureCounts,
  getNextLectureStatus,
  getOverallProgress,
  getSubjectLectures,
  getSubjectProgress,
  LECTURE_STATUSES,
  LECTURE_TYPES
} from "./progress.js";
import { getCurrentSubjectId, navigateTo, updateNavigation } from "./navigation.js";
import { readFormRecord } from "./validation.js";

const state = {
  subjects: [],
  lectures: [],
  grades: [],
  attachments: [],
  subjectCourseAttachments: [],
  legacyRecords: [],
  welcomeDismissed: false
};
const pageContent = document.querySelector("#page-content");
const loadingState = document.querySelector("#loading-state");
const errorState = document.querySelector("#error-state");
const appContent = document.querySelector("#app-content");
const notice = document.querySelector("#notice");
const dialog = document.querySelector("#record-dialog");
const form = document.querySelector("#record-form");
let mutationInProgress = false;
let noticeTimer;
const openedFileUrls = new Set();
const exportedPdfUrls = new Map();
let pdfExportInProgress = false;

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
}

const LECTURE_SECTIONS = [
  { id: "doctor-theory", source: "doctor", type: "theory", label: "محاضرات نظرية - الدكتور", shortLabel: "نظرية الدكتور", color: "blue" },
  { id: "doctor-practical", source: "doctor", type: "practical", label: "محاضرات عملية - الدكتور", shortLabel: "عملية الدكتور", color: "green" },
  { id: "library-theory", source: "library", type: "theory", label: "محاضرات نظرية - المكتبات", shortLabel: "نظرية المكتبات", color: "purple" },
  { id: "library-practical", source: "library", type: "practical", label: "محاضرات عملية - المكتبات", shortLabel: "عملية المكتبات", color: "orange" }
];

function lectureSource(lecture) {
  return lecture.source === "library" ? "library" : "doctor";
}

function getSectionSettings(subject) {
  return {
    "doctor-theory": true,
    "doctor-practical": true,
    "library-theory": false,
    "library-practical": false,
    ...(subject.lectureSections || {})
  };
}

function numberText(value) {
  return Number(value).toLocaleString("ar");
}

function percentText(value) {
  return `${numberText(value)}٪`;
}

function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function defaultLectureTitle(subjectId, type, source = "doctor") {
  const prefix = type === "theory" ? "محاضرة نظرية" : "محاضرة عملية";
  const existingTitles = getSubjectLectures(subjectId, state.lectures)
    .filter((lecture) => lecture.type === type && lectureSource(lecture) === source)
    .map((lecture) => lecture.title.trim());
  const numberPattern = new RegExp(`^${prefix} ([0-9٠-٩]+)$`);
  const toAsciiDigits = (value) => value.replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
  const highestNumber = existingTitles.reduce((highest, title) => {
    const match = title.match(numberPattern);
    return match ? Math.max(highest, Number(toAsciiDigits(match[1]))) : highest;
  }, 0);
  let nextNumber = highestNumber + 1;
  while (existingTitles.includes(`${prefix} ${nextNumber}`)) nextNumber += 1;
  return `${prefix} ${nextNumber}`;
}

function nextLectureCreatedAt(subjectId) {
  const latest = getSubjectLectures(subjectId, state.lectures)
    .reduce((time, lecture) => Math.max(time, Date.parse(lecture.createdAt) || 0), 0);
  return new Date(Math.max(Date.now(), latest + 1)).toISOString();
}

function getSubject(id) {
  return state.subjects.find((subject) => subject.id === id);
}

function getRecord(type, id) {
  if (type === "subject") return state.subjects.find((record) => record.id === id);
  if (type === "lecture") return state.lectures.find((record) => record.id === id);
  if (type === "grade") return state.grades.find((record) => record.id === id);
  return undefined;
}

function iconBook() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z"></path><path d="M4 6h12"></path></svg>';
}

function iconLecture(type) {
  return type === "theory"
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z"></path><path d="M4 6h12M8 10h8M8 14h6"></path></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6M10 3v6l-5.5 9.5A2.3 2.3 0 0 0 6.5 22h11a2.3 2.3 0 0 0 2-3.5L14 9V3"></path><path d="M7 16h10"></path></svg>';
}

function statusIcon(statusId) {
  if (statusId === "needsReview") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5"></path><path d="M19 12a7 7 0 1 1-2-5l3 5"></path></svg>';
  }
  if (statusId === "mastered") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="m8 12 2.5 2.5L16 9"></path></svg>';
  }
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle></svg>';
}

function renderTimoWelcome() {
  if (state.welcomeDismissed) return "";
  return `<aside class="timo-welcome" aria-label="مرحباً من تيمو">
    <div class="timo-mascot" aria-hidden="true"><svg viewBox="0 0 64 64"><path d="M15 27c0-10 7-17 17-17s17 7 17 17v17a8 8 0 0 1-8 8H23a8 8 0 0 1-8-8V27Z"></path><path d="M24 30h.1M40 30h.1M25 40c4 4 10 4 14 0M32 10V5m0 0h8"></path></svg></div>
    <div class="timo-copy"><strong>Hi, I'm Timo!</strong><span>Developed by Ghadeer.</span><p>أهلاً فيك! خلّينا ننظّم رحلتك الدراسية خطوة بخطوة.</p></div>
    <button class="icon-button timo-dismiss" type="button" data-action="dismiss-welcome" aria-label="إخفاء رسالة الترحيب">×</button>
  </aside>`;
}

function renderSummary() {
  const progress = getOverallProgress(state.lectures);
  const counts = getLectureCounts(state.lectures);
  const theoryCount = state.lectures.filter((lecture) => lecture.type === "theory").length;
  const practicalCount = state.lectures.filter((lecture) => lecture.type === "practical").length;
  return `<section class="summary-grid" aria-label="ملخص الرحلة الدراسية">
    <article class="summary-card"><span class="summary-icon icon-blue" aria-hidden="true">${iconBook()}</span><p class="summary-label">المواد الدراسية</p><p class="summary-value">${numberText(state.subjects.length)} <span>مواد</span></p><p class="summary-caption">موادك المسجلة في StudyFlow</p></article>
    <article class="summary-card"><span class="summary-icon icon-neutral" aria-hidden="true">${iconLecture("theory")}</span><p class="summary-label">إجمالي المحاضرات</p><p class="summary-value">${numberText(progress.total)} <span>محاضرة</span></p><p class="summary-caption">${numberText(theoryCount)} نظرية · ${numberText(practicalCount)} عملية</p></article>
    <article class="summary-card summary-card-mastered ${progress.total > 0 && progress.mastered === progress.total ? "has-progress" : ""}"><span class="summary-icon icon-green" aria-hidden="true">✓</span><p class="summary-label">نسبة المحاضرات المتقنة</p><p class="summary-value">${percentText(progress.percent)}</p><progress class="progress progress-mastered summary-progress" value="${progress.mastered}" max="${progress.total || 1}" aria-label="أتقنت ${progress.mastered} من ${progress.total} محاضرة">${progress.percent}%</progress><p class="summary-caption">${numberText(progress.mastered)} من ${numberText(progress.total)} جاهزة للامتحان</p></article>
    <article class="summary-card"><span class="summary-icon icon-amber" aria-hidden="true">◷</span><p class="summary-label">تحتاج مراجعة</p><p class="summary-value">${numberText(counts.needsReview || 0)} <span>محاضرة</span></p><p class="summary-caption">من مجموع موادك الدراسية</p></article>
  </section>`;
}

function renderSubjectCard(subject) {
  const progress = getSubjectProgress(subject.id, state.lectures);
  const isComplete = progress.total > 0 && progress.mastered === progress.total;
  const subjectProgress = (label, mastered, total, type) => `<div class="subject-progress-item">
    <span class="subject-progress-line"><span>${label}</span><strong>${numberText(mastered)} / ${numberText(total)}</strong></span>
    <progress class="progress progress-${type}" value="${mastered}" max="${total || 1}" aria-label="${label}: ${numberText(mastered)} من ${numberText(total)}"></progress>
  </div>`;
  return `<a class="subject-card ${isComplete ? "is-complete" : ""}" href="#subject=${encodeURIComponent(subject.id)}" data-subject-route="${escapeHTML(subject.id)}">
    <span class="subject-card-icon" aria-hidden="true">${iconBook()}</span><span class="subject-card-arrow" aria-hidden="true">←</span>
    <span class="subject-card-content"><strong class="subject-name">${escapeHTML(subject.name)}</strong><span class="subject-description">${escapeHTML(subject.description || subject.code || "مادة دراسية")}</span><span class="subject-mastery-label ${isComplete ? "is-complete" : ""}">${isComplete ? "✓ مكتملة — جميع المحاضرات متقنة" : progress.total ? "قيد الإنجاز" : "لا توجد محاضرات"}</span></span>
    <div class="subject-progress-list" aria-label="تقدم محاضرات المادة">
      ${subjectProgress("النظري", progress.theoryMastered, progress.theory, "theory")}
      ${subjectProgress("العملي", progress.practicalMastered, progress.practical, "practical")}
    </div>
  </a>`;
}

function renderLegacyNotice() {
  if (!state.legacyRecords.length) return "";
  return `<aside class="legacy-notice" role="note"><div><strong>احتفظنا ببعض البيانات القديمة بأمان.</strong><p>تعذّر تصنيف ${numberText(state.legacyRecords.length)} سجل قديم كمحاضرات نظرية/عملية أو تعيين حالة دراسة موثوقة. صدّر الأرشيف لمراجعته واستعادته يدوياً.</p></div><button class="button button-secondary button-small" type="button" data-action="export-legacy">تصدير الأرشيف</button></aside>`;
}

function renderPageFooter() {
  return `<footer class="dashboard-footer"><span>StudyFlow</span><span>بياناتك محفوظة محلياً في هذا المتصفح ولا تتم مزامنتها مع أجهزة أخرى.</span></footer>`;
}

function renderDashboard() {
  const empty = state.subjects.length === 0;
  const cards = state.subjects.map(renderSubjectCard).join("");
  return `<section class="page-view dashboard-view" id="dashboard" aria-labelledby="page-title">
    ${renderTimoWelcome()}
    <header class="page-heading"><div><p class="eyebrow">مساحة الدراسة الشخصية</p><h1 id="page-title">رحلتي الدراسية</h1><p class="page-subtitle">تابع تقدمك وأنجز موادك خطوة بخطوة.</p></div><span class="heading-mark" aria-hidden="true">${iconBook()}</span></header>
    ${renderLegacyNotice()}
    ${renderSummary()}
    <section class="subjects-section" id="subjects-section" aria-labelledby="subjects-heading">
      <div class="section-heading"><div><p class="eyebrow">موادك المسجلة</p><h2 id="subjects-heading">موادي الدراسية</h2><p class="section-description">افتح مادة لعرض محاضراتها النظرية والعملية.</p></div><div class="section-heading-actions"><span class="subject-count">${numberText(state.subjects.length)} مواد</span><button class="button button-primary" type="button" data-action="add-subject"><span class="button-plus" aria-hidden="true">+</span>إضافة مادة</button></div></div>
      <div class="subjects-grid" id="subject-list">${cards}</div>
      ${empty ? `<div class="empty-state"><span class="empty-icon" aria-hidden="true">${iconBook()}</span><h3>لا توجد مواد دراسية بعد</h3><p>أضف أول مادة لتبدأ تنظيم محاضراتك. لا نضيف بيانات تجريبية.</p></div>` : ""}
    </section>
    ${renderPageFooter()}
  </section>`;
}

function renderLectureCard(lecture) {
  const status = LECTURE_STATUSES.find((item) => item.id === lecture.status) || LECTURE_STATUSES[0];
  const next = getNextLectureStatus(status.id);
  const statusLabel = status.label;
  const attachment = state.attachments.find((item) => item.lectureId === lecture.id);
  const source = lectureSource(lecture);
  return `<article class="lecture-card ${status.color} lecture-card-${source}-${lecture.type}" data-lecture-id="${escapeHTML(lecture.id)}">
    <div class="lecture-card-heading"><h3>${escapeHTML(lecture.title)}</h3>
      <details class="lecture-menu"><summary aria-label="خيارات المحاضرة ${escapeHTML(lecture.title)}"><span aria-hidden="true">⋮</span></summary>
        <div class="lecture-menu-items">
          ${attachment ? `<span class="lecture-menu-file-name" title="${escapeHTML(attachment.fileName)}">${escapeHTML(attachment.fileName)}</span><button type="button" data-action="open-lecture-file" data-id="${escapeHTML(lecture.id)}">فتح الملف</button><button type="button" data-action="download-lecture-file" data-id="${escapeHTML(lecture.id)}">تنزيل الملف</button>` : ""}
          <button type="button" data-action="edit-lecture" data-id="${escapeHTML(lecture.id)}">تعديل</button>
          <button class="danger-text" type="button" data-action="delete-lecture" data-id="${escapeHTML(lecture.id)}">حذف</button>
        </div>
      </details>
    </div>
    <div class="lecture-card-meta">
      <button class="status-cycle ${status.color}" type="button" data-action="cycle-status" data-id="${escapeHTML(lecture.id)}" title="الحالة الحالية: ${status.label}. انقر للتغيير إلى: ${next.label}" aria-label="الحالة الحالية: ${status.label}. انقر للتغيير إلى: ${next.label}">${statusIcon(status.id)}<span>${statusLabel}</span></button>
      ${attachment ? `<span class="lecture-file-indicator" title="${escapeHTML(attachment.fileName)}" aria-label="ملف مرفق: ${escapeHTML(attachment.fileName)}">ملف مرفق</span>` : ""}
    </div>
    <button class="lecture-file-action" type="button" data-action="${attachment ? "open-lecture-file" : "edit-lecture"}" data-id="${escapeHTML(lecture.id)}" aria-label="${attachment ? "فتح ملف المحاضرة" : "إرفاق ملف للمحاضرة"}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6M8 13h8M8 17h8"></path></svg>
      <span>${attachment ? "فتح الملف" : "إرفاق ملف"}</span>
    </button>
  </article>`;
}

function renderLectureSection(subjectId, section) {
  const lectures = getSubjectLectures(subjectId, state.lectures).filter((lecture) => lecture.type === section.type && lectureSource(lecture) === section.source);
  const mastered = lectures.filter((lecture) => lecture.status === "mastered").length;
  const cards = lectures.map(renderLectureCard).join("");
  return `<section class="lecture-section lecture-section-${section.id} section-accent-${section.color}" aria-labelledby="${section.id}-heading">
    <div class="section-heading compact-heading lecture-section-heading"><button class="lecture-section-toggle" type="button" data-action="toggle-lecture-section" data-section-id="${section.id}" aria-expanded="false"><span class="section-type-icon">${iconLecture(section.type)}</span><span class="lecture-section-copy"><h2 id="${section.id}-heading">${section.label}</h2><span class="section-description">${numberText(lectures.length)} محاضرات</span></span><span class="lecture-section-chevron" aria-hidden="true">⌄</span></button>
      <button class="button button-small button-secondary" type="button" data-action="add-lecture" data-type="${section.type}" data-source="${section.source}" data-subject-id="${escapeHTML(subjectId)}">إضافة محاضرة</button></div>
    <div class="lecture-section-content" hidden>${lectures.length ? `<div class="lecture-grid">${cards}</div>` : `<div class="category-empty"><p>لا توجد محاضرات في هذا القسم بعد.</p><button class="text-button" type="button" data-action="add-lecture" data-type="${section.type}" data-source="${section.source}" data-subject-id="${escapeHTML(subjectId)}">إضافة محاضرة</button>`}</div></div>
  </section>`;
}

function renderPdfExportType(subjectId, type) {
  const lectures = getSubjectLectures(subjectId, state.lectures).filter((lecture) => lecture.type === type);
  const attachments = lectures.filter((lecture) => state.attachments.some((item) => item.lectureId === lecture.id));
  const label = type === "theory" ? "نظرية" : "عملية";
  return `<div class="pdf-export-action">
    <button class="button button-secondary" type="button" data-action="export-lecture-pdfs" data-type="${type}" data-subject-id="${escapeHTML(subjectId)}">دمج المحاضرات ${label} PDF</button>
    <progress class="pdf-export-progress" data-export-progress="${type}" max="100" value="0" aria-label="تقدم تجهيز ملف PDF" hidden></progress>
    <p class="pdf-export-status" data-export-status="${type}" role="status" aria-live="polite"></p>
    <a class="pdf-export-download" data-export-download="${type}" hidden></a>
    <ul class="pdf-export-excluded" data-export-excluded="${type}" hidden></ul>
  </div>`;
}

function renderPdfExportSection(subjectId) {
  return `<section class="pdf-export-section" aria-labelledby="pdf-export-heading">
    <h2 id="pdf-export-heading">دمج المحاضرات PDF</h2>
    <div class="pdf-export-actions">${renderPdfExportType(subjectId, "theory")}${renderPdfExportType(subjectId, "practical")}</div>
  </section>`;
}

function renderSubjectDetails(subject) {
  const progress = getSubjectProgress(subject.id, state.lectures);
  const courseAttachment = state.subjectCourseAttachments.find((item) => item.subjectId === subject.id);
  const sectionSettings = getSectionSettings(subject);
  const subjectGrade = (type, label, value) => `<label class="subject-grade-badge"><span>${label}</span><input class="subject-grade-input" type="number" min="0" step="any" inputmode="decimal" value="${value ?? ""}" placeholder="—" data-subject-grade="${type}" data-subject-id="${escapeHTML(subject.id)}" aria-label="درجة ${label}"></label>`;
  const overviewStat = (label, percent, total, type, typeLabel) => {
    const completed = type === "total" ? progress.mastered : type === "theory" ? progress.theoryMastered : progress.practicalMastered;
    const isComplete = total > 0 && completed === total;
    return `<article class="overview-stat overview-stat-${type} ${isComplete ? "is-complete" : ""}">
      <span>${label}</span>
      <strong>${numberText(completed)} / ${numberText(total)}</strong>
      <progress class="progress progress-mastered overview-stat-progress" value="${percent}" max="100" aria-label="${typeLabel}: ${numberText(completed)} من ${numberText(total)} محاضرة، النسبة ${percent}%">${percent}%</progress>
    </article>`;
  };
  return `<section class="page-view details-view" aria-labelledby="detail-title">
    <a class="back-link" href="#dashboard" data-route="dashboard"><span aria-hidden="true">←</span> العودة إلى رحلتي الدراسية</a>
    <header class="detail-heading"><div class="detail-title-group"><span class="detail-icon">${iconBook()}</span><div class="detail-title-copy"><p class="eyebrow">تفاصيل المادة</p><div class="detail-title-row"><h1 id="detail-title">${escapeHTML(subject.name)}</h1><div class="subject-grade-badges" aria-label="علامات المادة">${subjectGrade("theoryGrade", "نظري", subject.theoryGrade)}${subjectGrade("practicalGrade", "عملي", subject.practicalGrade)}</div></div>${subject.description ? `<p class="section-description">${escapeHTML(subject.description)}</p>` : ""}</div></div><div class="subject-detail-actions">${subject.code ? `<span class="subject-code">${escapeHTML(subject.code)}</span>` : ""}<button class="text-button" type="button" data-action="edit-subject" data-id="${escapeHTML(subject.id)}">تعديل المادة</button><button class="text-button danger-text" type="button" data-action="delete-subject" data-id="${escapeHTML(subject.id)}">حذف المادة</button></div></header>
    <div class="lecture-section-toggles" aria-label="أقسام المحاضرات">${LECTURE_SECTIONS.map((section) => `<button class="lecture-section-toggle-chip section-chip-${section.color} ${sectionSettings[section.id] ? "is-enabled" : ""}" type="button" data-action="toggle-lecture-section-enabled" data-section-id="${section.id}" aria-pressed="${sectionSettings[section.id]}"><span>${iconLecture(section.type)}</span>${section.shortLabel}<b>${sectionSettings[section.id] ? "مفعّل" : "معطّل"}</b></button>`).join("")}</div>
    <div class="detail-primary-action">
      <button class="button button-primary" type="button" data-action="add-lecture" data-type="theory" data-source="doctor" data-subject-id="${escapeHTML(subject.id)}"><span class="button-plus" aria-hidden="true">+</span>إضافة محاضرة</button>
      ${courseAttachment ? `<button class="button button-secondary" type="button" data-action="open-subject-course-file" data-subject-id="${escapeHTML(subject.id)}">فتح ملف الدورات</button><button class="button button-secondary" type="button" data-action="choose-subject-course-file" data-subject-id="${escapeHTML(subject.id)}">تغيير ملف الدورات</button>` : `<button class="button button-secondary" type="button" data-action="choose-subject-course-file" data-subject-id="${escapeHTML(subject.id)}">إرفاق ملف الدورات</button>`}
      <input class="visually-hidden" type="file" data-subject-course-file="${escapeHTML(subject.id)}" aria-label="اختيار ملف دورات ${escapeHTML(subject.name)}">
    </div>
    <section class="subject-overview" aria-label="ملخص تقدم المادة">
      ${overviewStat("إجمالي المحاضرات", progress.total ? Math.round((progress.mastered / progress.total) * 100) : 0, progress.total, "total", "إجمالي المحاضرات")}
      ${overviewStat("محاضرات نظرية", progress.theory ? Math.round((progress.theoryMastered / progress.theory) * 100) : 0, progress.theory, "theory", "محاضرات نظرية")}
      ${overviewStat("محاضرات عملية", progress.practical ? Math.round((progress.practicalMastered / progress.practical) * 100) : 0, progress.practical, "practical", "محاضرات عملية")}
    </section>
    <section class="status-counts" aria-label="عدد المحاضرات في كل حالة">${LECTURE_STATUSES.map((status) => {
      const count = progress.counts[status.id] || 0;
      return `<article class="status-count ${status.color}">
        <span class="status-count-label">${status.label}</span>
        <strong>${numberText(count)}</strong>
      </article>`;
    }).join("")}</section>
    ${LECTURE_SECTIONS.filter((section) => sectionSettings[section.id]).map((section) => renderLectureSection(subject.id, section)).join("")}
    ${renderPdfExportSection(subject.id)}
    ${renderPageFooter()}
  </section>`;
}

function renderApp() {
  const subject = getSubject(getCurrentSubjectId());
  pageContent.innerHTML = subject ? renderSubjectDetails(subject) : renderDashboard();
  updateNavigation(Boolean(subject));
  if (subject) refreshPdfExportSummaries(subject.id);
  if (location.hash === "#subjects") document.querySelector("#subjects-section")?.scrollIntoView();
}

async function loadData() {
  await openDatabase();
  const [subjects, lectures, grades, legacyRecords, welcomeDismissed, attachments, subjectCourseAttachments] = await Promise.all([
    getSubjects(), getLectures(), getGrades(), getLegacyRecords(), getSetting("timoWelcomeDismissed"),
    getLectureAttachments(), getSubjectCourseAttachments()
  ]);
  state.subjects = subjects;
  state.lectures = lectures;
  state.grades = grades;
  state.legacyRecords = legacyRecords;
  state.welcomeDismissed = welcomeDismissed === true;
  state.attachments = attachments;
  state.subjectCourseAttachments = subjectCourseAttachments;
}

function showNotice(message, isError = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.classList.toggle("notice-error", isError);
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 6000);
}

async function hasPdfSignature(blob) {
  if (!(blob instanceof Blob) || blob.size < 5) return false;
  const header = new TextDecoder().decode(await blob.slice(0, 1024).arrayBuffer());
  return header.includes("%PDF-");
}

async function refreshPdfExportSummaries(subjectId) {
  const types = ["theory", "practical"];
  try {
    const summaries = await Promise.all(types.map(async (type) => {
      const lectures = getSubjectLectures(subjectId, state.lectures).filter((lecture) => lecture.type === type);
      const attached = lectures.filter((lecture) => state.attachments.some((item) => item.lectureId === lecture.id));
      const pdfCount = (await Promise.all(attached.map(async (lecture) => {
        const attachment = await getLectureAttachment(lecture.id);
        return attachment?.blob ? hasPdfSignature(attachment.blob) : false;
      }))).filter(Boolean).length;
      return { type, lectures, attached, pdfCount };
    }));
    for (const { type, lectures, attached, pdfCount } of summaries) {
      const summary = [...pageContent.querySelectorAll("[data-export-summary]")]
        .find((element) => element.dataset.exportSummary === type && element.dataset.subjectId === subjectId);
      if (!summary || getCurrentSubjectId() !== subjectId) continue;
      summary.textContent = attached.length
        ? `${numberText(pdfCount)} مرفق PDF صالح حسب محتوى الملف من ${numberText(attached.length)} مرفق · ${numberText(lectures.length)} محاضرة`
        : "لا توجد ملفات مرفقة لهذه المحاضرات.";
    }
  } catch (error) {
    const summaries = pageContent.querySelectorAll("[data-export-summary]");
    summaries.forEach((summary) => {
      if (summary.dataset.subjectId === subjectId) summary.textContent = "تعذّر التحقق من نوع المرفقات.";
    });
    showNotice(error.message || "تعذّر التحقق من ملفات PDF المحفوظة.", true);
  }
}

async function startApplication() {
  loadingState.hidden = false;
  errorState.hidden = true;
  appContent.hidden = true;
  try {
    await loadData();
    loadingState.hidden = true;
    appContent.hidden = false;
    renderApp();
  } catch (error) {
    loadingState.hidden = true;
    document.querySelector("#startup-error-message").textContent = error.message || "تعذّر تحميل البيانات من قاعدة البيانات المحلية.";
    errorState.hidden = false;
  }
}

function field(name, label, value = "", options = {}) {
  const type = options.type || "text";
  const maxLength = options.maxLength || 300;
  const placeholder = options.placeholder ? ` placeholder="${escapeHTML(options.placeholder)}"` : "";
  if (options.select) {
    const choices = options.select.map(([choiceValue, choiceLabel]) => `<option value="${choiceValue}"${value === choiceValue ? " selected" : ""}>${choiceLabel}</option>`).join("");
    return `<label class="form-field"><span>${label}</span><select name="${name}">${choices}</select><span class="field-error" data-error-for="${name}" hidden></span></label>`;
  }
  if (options.multiline) {
    return `<label class="form-field"><span>${label}</span><textarea name="${name}" maxlength="${maxLength}"${placeholder}>${escapeHTML(value)}</textarea><span class="field-error" data-error-for="${name}" hidden></span></label>`;
  }
  return `<label class="form-field"><span>${label}</span><input name="${name}" type="${type}" value="${escapeHTML(value)}" maxlength="${maxLength}"${options.required ? " required" : ""}${options.min !== undefined ? ` min="${options.min}"` : ""}${options.max !== undefined ? ` max="${options.max}"` : ""}${options.step ? ` step="${options.step}"` : ""}${placeholder}><span class="field-error" data-error-for="${name}" hidden></span></label>`;
}

function attachmentField(lecture) {
  const current = lecture.id
    ? state.attachments.find((attachment) => attachment.lectureId === lecture.id)
    : null;
  const acceptedFormats = ".pdf,.doc,.docx,.ppt,.pptx,.odt,.odp,.epub,.tex,.bib,.txt,.rtf,.md,.json,.xml,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.gif,.webp,.zip,.mp3,.m4a,.wav,.mp4,.mov,.avi";
  return `<div class="form-field attachment-field">
    <span id="attachment-label">إرفاق ملف المحاضرة</span>
    <div class="attachment-picker-row">
      <button class="button button-secondary" type="button" data-action="choose-attachment">اختيار ملف من الكمبيوتر</button>
      <input class="visually-hidden" type="file" name="attachment" accept="${acceptedFormats}" aria-labelledby="attachment-label">
      <span class="attachment-selected-name" data-attachment-selected-name>${current ? escapeHTML(current.fileName) : "لم يتم اختيار ملف"}</span>
      <button class="text-button" type="button" data-action="clear-selected-attachment" hidden>إزالة الملف المحدد</button>
    </div>
    ${current ? `<label class="attachment-remove"><input type="checkbox" name="removeAttachment"> إزالة الملف المرفق الحالي</label>` : ""}
    <span class="attachment-help">تُحفظ الملفات في هذا المتصفح فقط. نزّل الملف وافتحه من مستكشف الملفات لاستخدام تطبيق Windows الافتراضي.</span>
  </div>`;
}

function openRecordDialog(type, record = {}, subjectId = "", defaultLectureType = "theory") {
  const isEdit = Boolean(record.id);
  const titles = {
    subject: isEdit ? "تعديل المادة" : "إضافة مادة",
    lecture: isEdit ? "تعديل المحاضرة" : "إضافة محاضرة",
    grade: isEdit ? "تعديل التقييم" : "إضافة تقييم"
  };
  let fields = "";
  if (type === "subject") {
    fields = field("name", "اسم المادة", record.name, { required: true, maxLength: 100 }) +
      field("description", "وصف المادة (اختياري)", record.description, { maxLength: 300, multiline: true }) +
      field("code", "رمز المادة (اختياري)", record.code, { maxLength: 30 });
  } else if (type === "lecture") {
    fields = field("name", isEdit ? "عنوان المحاضرة" : "عنوان المحاضرة (اختياري)", record.title, {
      required: isEdit,
      maxLength: 120,
      placeholder: isEdit ? "" : "اتركه فارغاً لإنشاء عنوان تلقائي"
    }) +
      field("type", "نوع المحاضرة", record.type || defaultLectureType, { select: [["theory", "نظرية"], ["practical", "عملية"]] }) +
      field("source", "المصدر", record.source || "doctor", { select: [["doctor", "الدكتور"], ["library", "المكتبات"]] }) +
      field("status", "حالة الدراسة", record.status || "notStarted", { select: LECTURE_STATUSES.map((status) => [status.id, status.label]) }) +
      attachmentField(record);
  } else {
    fields = field("name", "اسم التقييم", record.name, { required: true, maxLength: 100 }) +
      field("score", "الدرجة المحصّلة", record.score ?? "", { required: true, type: "number", min: 0, step: "any" }) +
      field("maxScore", "الدرجة القصوى", record.maxScore ?? "", { required: true, type: "number", min: 0.01, step: "any" }) +
      field("weight", "الوزن (٪)", record.weight ?? "", { required: true, type: "number", min: 0, max: 100, step: "any" });
  }

  document.querySelector("#dialog-title").textContent = titles[type];
  document.querySelector("#dialog-fields").innerHTML = fields;
  document.querySelector("#form-error").hidden = true;
  form.dataset.type = type;
  form.dataset.recordId = record.id || "";
  form.dataset.subjectId = subjectId || record.subjectId || "";
  dialog.showModal();
  form.querySelector("input, textarea, select")?.focus();
}

function clearFieldErrors() {
  form.querySelectorAll(".field-error").forEach((error) => {
    error.hidden = true;
    error.textContent = "";
  });
  document.querySelector("#form-error").hidden = true;
}

function showValidationError(error) {
  const fieldName = error.field;
  const fieldError = fieldName && form.querySelector(`[data-error-for="${fieldName}"]`);
  if (fieldError) {
    fieldError.textContent = error.message;
    fieldError.hidden = false;
    form.querySelector(`[name="${fieldName}"]`)?.setAttribute("aria-invalid", "true");
  } else {
    const formError = document.querySelector("#form-error");
    formError.textContent = error.message;
    formError.hidden = false;
  }
}

function formError(message, fieldName) {
  const error = new Error(message);
  error.field = fieldName;
  return error;
}

async function runMutation(operation, successMessage, nextHash) {
  if (mutationInProgress) return;
  mutationInProgress = true;
  appContent.inert = true;
  appContent.setAttribute("aria-busy", "true");
  try {
    await operation();
    if (nextHash !== undefined) history.replaceState(null, "", nextHash || location.pathname + location.search);
    await loadData();
    renderApp();
    showNotice(successMessage);
  } catch (error) {
    renderApp();
    showNotice(error.message || "لم يتم حفظ التغيير. أعد المحاولة.", true);
  } finally {
    mutationInProgress = false;
    appContent.inert = false;
    appContent.removeAttribute("aria-busy");
  }
}

function closeDialog() {
  if (dialog.open) dialog.close();
}

function downloadLegacyArchive() {
  const data = JSON.stringify(state.legacyRecords, null, 2);
  const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "studyflow-legacy-archive.json";
  anchor.click();
  URL.revokeObjectURL(url);
}

async function openLectureFile(lectureId) {
  await openStoredFile(
    () => getLectureAttachment(lectureId),
    "جارٍ فتح ملف المحاضرة",
    "لم يتم العثور على ملف هذه المحاضرة في قاعدة البيانات.",
    "تعذّر فتح ملف المحاضرة من التخزين المحلي."
  );
}

async function openSubjectCourseFile(subjectId) {
  await openStoredFile(
    () => getSubjectCourseAttachment(subjectId),
    "جارٍ فتح ملف الدورات",
    "لم يتم العثور على ملف الدورات لهذه المادة في قاعدة البيانات.",
    "تعذّر فتح ملف الدورات من التخزين المحلي."
  );
}

async function openStoredFile(loadAttachment, title, missingMessage, errorMessage) {
  const fileWindow = window.open("about:blank", "_blank");
  if (!fileWindow) {
    showNotice("تعذّر فتح نافذة الملف. اسمح بالنوافذ المنبثقة لهذا التطبيق ثم أعد المحاولة.", true);
    return;
  }
  fileWindow.opener = null;
  fileWindow.document.title = title;
  fileWindow.document.body.textContent = "جارٍ تحميل الملف من التخزين المحلي…";
  let url;
  try {
    const attachment = await loadAttachment();
    if (!attachment?.blob) throw new Error(missingMessage);
    url = URL.createObjectURL(attachment.blob);
    openedFileUrls.add(url);
    fileWindow.location.replace(url);
    const cleanupTimer = setInterval(() => {
      if (!fileWindow.closed) return;
      clearInterval(cleanupTimer);
      openedFileUrls.delete(url);
      URL.revokeObjectURL(url);
    }, 1000);
  } catch (error) {
    fileWindow.close();
    if (url) {
      openedFileUrls.delete(url);
      URL.revokeObjectURL(url);
    }
    showNotice(error.message || errorMessage, true);
  }
}

async function downloadLectureFile(lectureId) {
  let url;
  try {
    const attachment = await getLectureAttachment(lectureId);
    if (!attachment?.blob) throw new Error("لم يتم العثور على ملف هذه المحاضرة في قاعدة البيانات.");
    url = URL.createObjectURL(attachment.blob);
    openedFileUrls.add(url);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = attachment.fileName;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => {
      openedFileUrls.delete(url);
      URL.revokeObjectURL(url);
    }, 60000);
  } catch (error) {
    if (url) {
      openedFileUrls.delete(url);
      URL.revokeObjectURL(url);
    }
    showNotice(error.message || "تعذّر تنزيل ملف المحاضرة من التخزين المحلي.", true);
  }
}

function renderExcludedPdfFiles(type, excluded) {
  const list = pageContent.querySelector(`[data-export-excluded="${type}"]`);
  if (!list) return;
  list.replaceChildren();
  list.hidden = excluded.length === 0;
  if (!excluded.length) return;
  const heading = document.createElement("li");
  heading.className = "pdf-export-excluded-heading";
  heading.textContent = "لم تُضمّن هذه الملفات؛ نزّلها منفرداً إذا لزم:";
  list.append(heading);
  for (const item of excluded) {
    const row = document.createElement("li");
    const description = document.createElement("span");
    description.textContent = `${item.fileName}: ${item.reason}`;
    const download = document.createElement("button");
    download.className = "text-button";
    download.type = "button";
    download.dataset.action = "download-lecture-file";
    download.dataset.id = item.lectureId;
    download.textContent = "تنزيل";
    row.append(description, download);
    list.append(row);
  }
}

function safePdfFileName(subjectName, type) {
  const safeName = subjectName
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .trim()
    .replace(/[. ]+$/g, "")
    .replace(/\s+/g, "_") || "StudyFlow";
  return `${safeName}_محاضرات_${type === "theory" ? "نظرية" : "عملية"}.pdf`;
}

async function exportSubjectLecturesPdf(subjectId, type) {
  if (pdfExportInProgress) return;
  const subject = getSubject(subjectId);
  if (!subject || !["theory", "practical"].includes(type)) {
    showNotice("تعذّر تحديد المادة أو نوع المحاضرات المراد تصديرها.", true);
    return;
  }

  const button = pageContent.querySelector(`[data-action="export-lecture-pdfs"][data-type="${type}"][data-subject-id="${CSS.escape(subjectId)}"]`);
  const progress = [...pageContent.querySelectorAll("[data-export-progress]")].find((item) => item.dataset.exportProgress === type);
  const status = [...pageContent.querySelectorAll("[data-export-status]")].find((item) => item.dataset.exportStatus === type);
  if (!button || !progress || !status) {
    showNotice("تعذّر العثور على عناصر تصدير هذا النوع من المحاضرات.", true);
    return;
  }

  const lectures = getSubjectLectures(subjectId, state.lectures).filter((lecture) => lecture.type === type);
  const attachments = lectures
    .map((lecture) => ({ lecture, metadata: state.attachments.find((item) => item.lectureId === lecture.id) }))
    .filter((item) => item.metadata);
  if (!attachments.length) {
    renderExcludedPdfFiles(type, []);
    status.textContent = "لا توجد مرفقات لهذه المحاضرات.";
    showNotice("لا توجد مرفقات لمحاضرات هذا النوع في المادة المحددة.", true);
    return;
  }

  pdfExportInProgress = true;
  pageContent.querySelectorAll('[data-action="export-lecture-pdfs"]').forEach((control) => { control.disabled = true; });
  progress.hidden = false;
  progress.max = attachments.length;
  progress.value = 0;
  status.textContent = "جارٍ فحص الملفات وتجهيز PDF محلياً…";
  const excluded = [];
  let merged;
  let includedCount = 0;

  try {
    const { PDFDocument } = globalThis.PDFLib || {};
    if (!PDFDocument) throw new Error("مكتبة إنشاء ملفات PDF غير متاحة. أعد تحميل الصفحة وحاول مرة أخرى.");
    merged = await PDFDocument.create();

    for (let index = 0; index < attachments.length; index += 1) {
      const { lecture, metadata } = attachments[index];
      const attachment = await getLectureAttachment(lecture.id);
      if (!attachment?.blob) {
        excluded.push({ lectureId: lecture.id, fileName: metadata.fileName, reason: "تعذّر العثور على الملف المحفوظ." });
      } else if (!(await hasPdfSignature(attachment.blob))) {
        excluded.push({ lectureId: lecture.id, fileName: attachment.fileName, reason: "الملف ليس PDF؛ لم يتم تحويله أو تضمينه." });
      } else {
        try {
          const source = await PDFDocument.load(await attachment.blob.arrayBuffer());
          if (!source.getPageCount()) throw new Error("لا يحتوي الملف على صفحات.");
          const pages = await merged.copyPages(source, source.getPageIndices());
          pages.forEach((page) => merged.addPage(page));
          includedCount += 1;
        } catch {
          excluded.push({ lectureId: lecture.id, fileName: attachment.fileName, reason: "تعذّرت قراءة هذا الملف كملف PDF صالح." });
        }
      }
      progress.value = index + 1;
      status.textContent = `تم فحص ${numberText(index + 1)} من ${numberText(attachments.length)} مرفق.`;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }

    renderExcludedPdfFiles(type, excluded);
    if (!includedCount) {
      status.textContent = "لم يتم إنشاء ملف: لا توجد مرفقات PDF صالحة للدمج.";
      showNotice("لم نعثر على أي مرفق PDF صالح للدمج. الملفات الأخرى متاحة للتنزيل منفردة أدناه.", true);
      return;
    }

    const fileName = safePdfFileName(subject.name, type);
    const bytes = await merged.save();
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const key = `${subjectId}:${type}`;
    const previousUrl = exportedPdfUrls.get(key);
    if (previousUrl) {
      openedFileUrls.delete(previousUrl);
      URL.revokeObjectURL(previousUrl);
    }
    exportedPdfUrls.set(key, url);
    openedFileUrls.add(url);
    const download = [...pageContent.querySelectorAll("[data-export-download]")]
      .find((item) => item.dataset.exportDownload === type);
    download.href = url;
    download.download = fileName;
    download.hidden = false;
    download.click();

    status.textContent = excluded.length
      ? `تم دمج ${numberText(includedCount)} ملف PDF وتنزيله. لم تُضمّن ${numberText(excluded.length)} ملفات؛ راجع القائمة أدناه.`
      : `تم دمج ${numberText(includedCount)} ملف PDF وتنزيله بنجاح.`;
    showNotice(`تم تنزيل «${fileName}». أرفقه يدوياً في تبويب ChatGPT. ${excluded.length ? `يوجد ${numberText(excluded.length)} مرفقات لم تُضمّن؛ راجع القائمة.` : ""}`);
  } catch (error) {
    renderExcludedPdfFiles(type, excluded);
    status.textContent = error.message || "تعذّر إنشاء ملف PDF.";
    showNotice(error.message || "تعذّر إنشاء ملف PDF من المرفقات المحلية.", true);
  } finally {
    progress.hidden = true;
    pdfExportInProgress = false;
    pageContent.querySelectorAll('[data-action="export-lecture-pdfs"]').forEach((control) => { control.disabled = false; });
  }
}

function updateAttachmentControls() {
  const input = form.elements.namedItem("attachment");
  if (!(input instanceof HTMLInputElement)) return;
  const selected = input.files?.[0];
  const selectedName = form.querySelector("[data-attachment-selected-name]");
  const clearButton = form.querySelector("[data-action=clear-selected-attachment]");
  const removeCheckbox = form.elements.namedItem("removeAttachment");
  const current = state.attachments.find((attachment) => attachment.lectureId === form.dataset.recordId);
  selectedName.textContent = selected?.name || current?.fileName || "لم يتم اختيار ملف";
  clearButton.hidden = !selected;
  if (removeCheckbox) removeCheckbox.disabled = Boolean(selected);
}

document.addEventListener("click", (event) => {
  const routeSubject = event.target.closest("[data-subject-route]");
  if (routeSubject) {
    event.preventDefault();
    navigateTo(`subject=${encodeURIComponent(routeSubject.dataset.subjectRoute)}`);
    return;
  }
  const routeLink = event.target.closest("[data-route]");
  if (routeLink) {
    event.preventDefault();
    navigateTo(routeLink.dataset.route);
    renderApp();
    if (routeLink.dataset.route === "subjects") document.querySelector("#subjects-section")?.scrollIntoView();
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id, type, source, subjectId } = button.dataset;
  if (action === "edit-lecture" || action === "delete-lecture" || action === "open-lecture-file" || action === "download-lecture-file") {
    button.closest(".lecture-menu")?.removeAttribute("open");
  }
  if (action === "close-dialog") closeDialog();
  else if (action === "choose-attachment") form.elements.namedItem("attachment")?.click();
  else if (action === "choose-subject-course-file") pageContent.querySelector(`[data-subject-course-file="${CSS.escape(subjectId)}"]`)?.click();
  else if (action === "open-subject-course-file") openSubjectCourseFile(subjectId);
  else if (action === "clear-selected-attachment") {
    form.elements.namedItem("attachment").value = "";
    updateAttachmentControls();
  }
  else if (action === "open-lecture-file") openLectureFile(id);
  else if (action === "download-lecture-file") downloadLectureFile(id);
  else if (action === "export-lecture-pdfs") exportSubjectLecturesPdf(subjectId, type);
  else if (action === "add-subject") openRecordDialog("subject");
  else if (action === "edit-subject") {
    const subject = getRecord("subject", id);
    if (subject) openRecordDialog("subject", subject);
  } else if (action === "add-lecture") {
    openRecordDialog("lecture", { type, source }, subjectId, type);
  }
  else if (action === "toggle-lecture-section-enabled") {
    const subject = getSubject(getCurrentSubjectId());
    const sectionId = button.dataset.sectionId;
    if (!subject || !LECTURE_SECTIONS.some((section) => section.id === sectionId)) return;
    const settings = getSectionSettings(subject);
    const updatedSubject = { ...subject, lectureSections: { ...settings, [sectionId]: !settings[sectionId] }, updatedAt: new Date().toISOString() };
    runMutation(() => updateSubject(updatedSubject), "تم تحديث أقسام المحاضرات.");
  }
  else if (action === "toggle-lecture-section") {
    const content = button.closest(".lecture-section")?.querySelector(".lecture-section-content");
    if (!content) return;
    const expanded = !content.hidden;
    content.hidden = expanded;
    button.setAttribute("aria-expanded", String(!expanded));
    button.closest(".lecture-section")?.classList.toggle("is-expanded", !expanded);
  }
  else if (action === "edit-lecture") {
    const lecture = getRecord("lecture", id);
    if (lecture) openRecordDialog("lecture", lecture);
  } else if (action === "add-grade") openRecordDialog("grade", {}, subjectId);
  else if (action === "edit-grade") {
    const grade = getRecord("grade", id);
    if (grade) openRecordDialog("grade", grade);
  } else if (action === "cycle-status") {
    const lecture = getRecord("lecture", id);
    if (!lecture || mutationInProgress) return;
    const nextStatus = getNextLectureStatus(lecture.status);
    const updated = { ...lecture, status: nextStatus.id, updatedAt: new Date().toISOString() };
    runMutation(() => updateLecture(updated), `تم تحديث الحالة إلى «${nextStatus.label}».`);
  } else if (action === "delete-lecture") {
    const lecture = getRecord("lecture", id);
    if (lecture && confirm(`حذف المحاضرة «${lecture.title}»؟ لا يمكن التراجع عن هذا الإجراء.`)) {
      runMutation(() => deleteLecture(id), "تم حذف المحاضرة.");
    }
  } else if (action === "delete-subject") {
    const subject = getSubject(id);
    if (subject && confirm(`حذف المادة «${subject.name}» وكل محاضراتها ودرجاتها؟ لا يمكن التراجع عن هذا الإجراء.`)) {
      runMutation(() => deleteSubject(id), "تم حذف المادة وسجلاتها المرتبطة.", "");
    }
  } else if (action === "delete-grade" && confirm("حذف هذا التقييم؟")) {
    runMutation(() => deleteGrade(id), "تم حذف التقييم.");
  } else if (action === "dismiss-welcome") {
    runMutation(() => setSetting("timoWelcomeDismissed", true), "تم إخفاء رسالة الترحيب.");
  } else if (action === "export-legacy") downloadLegacyArchive();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (mutationInProgress) return;
  clearFieldErrors();

  const type = form.dataset.type;
  const id = form.dataset.recordId || "";
  const oldRecord = id ? getRecord(type, id) : undefined;
  let record;
  try {
    if (id && !oldRecord) throw new Error("لم يتم العثور على السجل المطلوب تعديله.");
    record = readFormRecord(new FormData(form), type, oldRecord);
    if (type !== "subject" && !getSubject(form.dataset.subjectId)) {
      throw formError("المادة المرتبطة غير موجودة.", "name");
    }
  } catch (error) {
    showValidationError(error);
    return;
  }

  const now = new Date().toISOString();
  const finalRecord = { ...oldRecord, ...record, createdAt: oldRecord?.createdAt || now, updatedAt: now };
  if (type !== "subject") finalRecord.subjectId = oldRecord?.subjectId || form.dataset.subjectId;
  if (type === "lecture") finalRecord.source = record.source || oldRecord?.source || "doctor";
  if (type === "lecture" && !oldRecord) {
    finalRecord.title = record.title || defaultLectureTitle(finalRecord.subjectId, finalRecord.type, finalRecord.source);
    finalRecord.createdAt = nextLectureCreatedAt(finalRecord.subjectId);
  }
  if (type === "subject" && !oldRecord) {
    finalRecord.lectureSections = {
      "doctor-theory": true,
      "doctor-practical": true,
      "library-theory": false,
      "library-practical": false
    };
  }
  const attachmentFile = type === "lecture" ? form.elements.namedItem("attachment").files?.[0] : undefined;
  const removeAttachment = type === "lecture" && Boolean(form.elements.namedItem("removeAttachment")?.checked);
  const operations = {
    subject: id ? () => updateSubject(finalRecord) : () => addSubject(finalRecord),
    lecture: id
      ? () => updateLecture(finalRecord, { file: attachmentFile, removeAttachment })
      : () => addLecture(finalRecord, attachmentFile),
    grade: id ? () => updateGrade(finalRecord) : () => addGrade(finalRecord)
  };
  const submitButton = document.querySelector("#save-record");
  submitButton.disabled = true;
  form.querySelectorAll("[data-action=close-dialog]").forEach((control) => { control.disabled = true; });
  closeDialog();
  await runMutation(
    operations[type],
    id ? "تم حفظ التعديلات." : "تمت إضافة السجل.",
    type === "subject" && !id ? `#subject=${encodeURIComponent(finalRecord.id)}` : undefined
  );
  submitButton.disabled = false;
  form.querySelectorAll("[data-action=close-dialog]").forEach((control) => { control.disabled = false; });
});

form.addEventListener("input", (event) => {
  const error = form.querySelector(`[data-error-for="${event.target.name}"]`);
  if (error) {
    error.hidden = true;
    error.textContent = "";
    event.target.removeAttribute("aria-invalid");
  }
});

form.addEventListener("change", (event) => {
  if (event.target.name === "attachment") updateAttachmentControls();
});

pageContent.addEventListener("change", (event) => {
  const gradeInput = event.target.closest("[data-subject-grade]");
  if (gradeInput instanceof HTMLInputElement) {
    const { subjectGrade, subjectId } = gradeInput.dataset;
    if (!subjectId || !["theoryGrade", "practicalGrade"].includes(subjectGrade)) {
      showNotice("تعذّر تحديد حقل الدرجة أو المادة.", true);
      return;
    }
    const grade = gradeInput.value.trim();
    if (grade && (!Number.isFinite(Number(grade)) || Number(grade) < 0)) {
      showNotice("أدخل درجة صحيحة تساوي صفراً أو أكثر.", true);
      return;
    }
    const subject = getSubject(subjectId);
    if (!subject) {
      showNotice("لم يتم العثور على المادة المرتبطة بالدرجة.", true);
      return;
    }
    const updatedSubject = { ...subject, updatedAt: new Date().toISOString() };
    if (grade) updatedSubject[subjectGrade] = Number(grade);
    else delete updatedSubject[subjectGrade];
    runMutation(() => updateSubject(updatedSubject), "تم حفظ الدرجة.");
    return;
  }

  const input = event.target.closest("[data-subject-course-file]");
  if (!input || !(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  if (!file) return;
  const subjectId = input.dataset.subjectCourseFile;
  input.value = "";
  runMutation(
    () => setSubjectCourseAttachment(subjectId, file),
    "تم حفظ ملف الدورات لهذه المادة."
  );
});

window.addEventListener("pagehide", () => {
  for (const url of openedFileUrls) URL.revokeObjectURL(url);
  openedFileUrls.clear();
  exportedPdfUrls.clear();
});

document.querySelector("#retry-load").addEventListener("click", startApplication);
window.addEventListener("hashchange", renderApp);
startApplication();
