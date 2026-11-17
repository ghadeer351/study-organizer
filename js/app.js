import {
  addGrade,
  addLecture,
  addAppointment,
  addSubject,
  deleteGrade,
  deleteLecture,
  deleteSubjectCourseFile,
  deleteAppointment,
  deleteSubject,
  getGrades,
  getLectureAttachment,
  clearLectureContents,
  getLectureAttachments,
  getLectures,
  getAppointments,
  getLegacyRecords,
  getSetting,
  getSubjectCourseFiles,
  getSubjectCourseAttachments,
  getSubjects,
  openDatabase,
  setSubjectCourseAttachments,
  setSetting,
  updateGrade,
  updateLecture,
  updateAppointment,
  updateSubject
} from "./storage.js";
import { createDatabaseBackup, restoreDatabaseBackup } from "./backup.js";
import { IMPORT_ROOT_SETTING_KEY, importFilesFromDirectory, isInboxInitialResetPending, linkImportDirectory, supportsFolderImport, syncImportDirectory } from "./importer.js";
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
import { askStudyFlowAI, classifyTelegramLecture } from "./ai/ai-client.js";
import { extractPdfText } from "./ai/pdf-extractor.js";
import {
  getTelegramSyncStatus, getTelegramQueue, getTelegramReviewQueue,
  getTelegramChats, saveTelegramChatSelection,
  downloadTelegramAttachment, acknowledgeTelegramItem, markTelegramItemForReview
} from "./ai/telegram-sync.js";
import { buildRelevantAIContext } from "./ai/context-manager.js";
import { loadChatHistory, appendChatHistory, getConversationContext, clearChatHistory } from "./ai/memory-manager.js";
import { getRelevantLectureDocuments } from "./ai/document-manager.js";
import { getStorageReport, formatBytes } from "./ai/storage-manager.js";
import { loadAIActivity, appendAIActivity } from "./ai/activity-manager.js";

const TIMO_LOGO_URL = new URL("../timo-logo.svg", import.meta.url).href;

const chatHistory = loadChatHistory();

const state = {
  subjects: [],
  lectures: [],
  grades: [],
  appointments: [],
  attachments: [],
  subjectCourseAttachments: [],
  legacyRecords: [],
  welcomeDismissed: false,
  importDirectoryName: "",
  importRootHandle: null,
  importSupported: false,
  importReport: null,
  telegramSyncToken: ""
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
let backupOperationInProgress = false;
let folderImportInProgress = false;

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
}

const LECTURE_SECTIONS = [
  { id: "doctor-theory", source: "doctor", type: "theory", label: "محاضرات نظرية", shortLabel: "محاضرات نظرية", color: "blue" },
  { id: "doctor-practical", source: "doctor", type: "practical", label: "محاضرات عملية", shortLabel: "محاضرات عملية", color: "green" },
  { id: "library-theory", source: "library", type: "theory", label: "نظري مكتبات", shortLabel: "نظري مكتبات", color: "purple" },
  { id: "library-practical", source: "library", type: "practical", label: "عملي مكتبات", shortLabel: "عملي مكتبات", color: "orange" }
];

function lectureSource(lecture) {
  return lecture.source === "library" ? "library" : "doctor";
}

function getSectionSettings(subject) {
  return {
    "doctor-theory": true,
    "doctor-practical": false,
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
  let nextNumber = highestNumber > 0 ? highestNumber + 1 : existingTitles.length + 1;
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
  if (type === "appointment") return state.appointments.find((record) => record.id === id);
  return undefined;
}

function iconBook() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z"></path><path d="M4 6h12"></path></svg>';
}

function iconEdit() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16.5-.8 4.3 4.3-.8L19 8.5 15.5 5 4 16.5Z"></path><path d="m13.5 7 3.5 3.5"></path></svg>';
}

function iconTrash() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5"></path></svg>';
}

function iconArrow() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13"></path><path d="m13 6 6 6-6 6"></path></svg>';
}

function iconCalendar() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="16" rx="2"></rect><path d="M8 3v4m8-4v4M4 10h16"></path></svg>';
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

function renderTimoWelcome() { return ""; }

function timoAvatarMarkup(className = "chat-avatar", alt = "") {
  return `<span class="${className}"><img src="${TIMO_LOGO_URL}" alt="${alt}" onerror="this.hidden=true;this.parentElement.classList.add('timo-logo-fallback')"></span>`;
}

function renderTimoChat() {
  const messages = chatHistory.map((item) => `<article class="chat-message ${item.role === "user" ? "chat-message-user" : "chat-message-assistant"}">${item.role === "assistant" ? timoAvatarMarkup() : ""}<div class="chat-bubble"><span class="chat-speaker">${item.role === "user" ? "أنت" : "المساعد الذكي"}</span><p>${escapeHTML(item.text)}</p></div></article>`).join("");
  return `<section class="timo-chat-panel" id="timo-chat"><header class="timo-chat-header"><div class="timo-chat-identity">${timoAvatarMarkup("timo-chat-avatar", "شعار تيمو")}<div class="timo-chat-title-group"><h2>المساعد الذكي</h2><span class="timo-name-badge">Timo</span><p>مساعدك الدراسي في StudyFlow</p></div></div><div class="timo-chat-header-actions"><span class="chat-status"><span aria-hidden="true">●</span> متصل</span><button class="timo-clear-chat" type="button" data-action="clear-timo-chat" title="حذف المحادثة" aria-label="حذف المحادثة">حذف المحادثة</button></div></header><div class="chat-messages" id="chat-messages" aria-live="polite"><article class="chat-message chat-message-assistant">${timoAvatarMarkup()}<div class="chat-bubble"><span class="chat-speaker">المساعد الذكي</span><p>أهلاً فيك! أنا مساعدك الدراسي الذكي. فيني أساعدك تفهم وضعك الدراسي وتتابع محاضراتك وامتحاناتك وتنجز بعض التعديلات. شو حابب نعمل اليوم؟</p></div></article>${messages}</div><form id="command-form" class="command-form chat-composer"><label class="command-input-wrap"><span>✎</span><input id="command-input" name="command" type="text" autocomplete="off" placeholder="اكتب رسالتك إلى المساعد الذكي..." aria-label="اكتب رسالتك إلى المساعد الذكي"></label><button class="button button-primary" type="submit">إرسال ➤</button></form><div class="chat-suggestions" aria-label="اقتراحات لأسئلة"><button type="button" data-command-suggestion="اعرض ملخص تقدمي الدراسي">ملخص تقدمي</button><button type="button" data-command-suggestion="ما المحاضرات التي تحتاج إلى مراجعة؟">محاضرات تحتاج مراجعة</button><button type="button" data-command-suggestion="ما أقرب امتحان لدي؟">أقرب امتحان</button></div><p class="chat-privacy-note">تُحفظ المحادثة على هذا الجهاز فقط. قد يطلب المساعد الذكي تأكيدك قبل تنفيذ أي إجراء.</p></section>`;
}
function renderSummary() {
  const progress = getOverallProgress(state.lectures);
  const counts = getLectureCounts(state.lectures);
  return `<section class="summary-grid" aria-label="ملخص الرحلة الدراسية">
    <article class="summary-card"><span class="summary-icon icon-blue" aria-hidden="true">${iconBook()}</span><p class="summary-label">المواد الدراسية</p><p class="summary-value">${numberText(state.subjects.length)} </p></article>
    <article class="summary-card"><span class="summary-icon icon-neutral" aria-hidden="true">${iconLecture("theory")}</span><p class="summary-label">إجمالي المحاضرات</p><p class="summary-value">${numberText(progress.total)} </p></article>
    <article class="summary-card summary-card-mastered ${progress.total > 0 && progress.mastered === progress.total ? "has-progress" : ""}"><span class="summary-icon icon-green" aria-hidden="true">✓</span><p class="summary-label">نسبة المحاضرات المتقنة</p><p class="summary-value">${percentText(progress.percent)}</p><progress class="progress progress-mastered summary-progress" value="${progress.mastered}" max="${progress.total || 1}" aria-label="أتقنت ${progress.mastered} من ${progress.total} محاضرة">${progress.percent}%</progress></article>
    <article class="summary-card"><span class="summary-icon icon-amber" aria-hidden="true">◷</span><p class="summary-label">تحتاج مراجعة</p><p class="summary-value">${numberText(counts.needsReview || 0)} <span>محاضرة</span></p></article>
  </section>`;
}

function renderSubjectCard(subject, index = 0) {
  const progress = getSubjectProgress(subject.id, state.lectures);
  const isComplete = progress.total > 0 && progress.mastered === progress.total;
  const subjectProgress = (label, mastered, total, type) => `<div class="subject-progress-item">
    <span class="subject-progress-line"><span>${label}</span><strong>${numberText(mastered)} / ${numberText(total)}</strong></span>
    <progress class="progress progress-${type}" value="${mastered}" max="${total || 1}" aria-label="${label}: ${numberText(mastered)} من ${numberText(total)}"></progress>
  </div>`;
  const today = new Date().toISOString().slice(0, 10);
  const appointmentCount = state.appointments.filter((appointment) =>
    appointment.subjectId === subject.id
    && appointmentType(appointment) !== "personal"
    && /^\\d{4}-\\d{2}-\\d{2}$/.test(appointment.date || "")
    && appointment.date >= today
  ).length;
  return `<article class="subject-card ${isComplete ? "is-complete" : ""}">
    <a class="subject-card-main" href="#subject=${encodeURIComponent(subject.id)}" data-subject-route="${escapeHTML(subject.id)}">
    <span class="subject-card-number" aria-label="رقم المادة">${numberText(index + 1)}</span><span class="subject-card-icon" aria-hidden="true">${iconBook()}</span><span class="subject-card-arrow" aria-hidden="true">←</span>
    <span class="subject-card-content"><strong class="subject-name">${escapeHTML(subject.name)}</strong>${subject.description || subject.code ? `<span class="subject-description">${escapeHTML(subject.description || subject.code)}</span>` : ""}</span>
    <div class="subject-progress-list" aria-label="تقدم محاضرات المادة">
      ${subjectProgress("النظري", progress.theoryMastered, progress.theory, "theory")}
      ${subjectProgress("العملي", progress.practicalMastered, progress.practical, "practical")}
    </div>
    </a><a class="subject-schedule-link" href="#schedule">المواعيد${appointmentCount ? ` (${numberText(appointmentCount)})` : ""}</a>
  </article>`;
}

function formatAppointmentDate(date) {
  if (!date) return "لم يُحدد التاريخ";
  const [year, month, day] = date.split("-").map(Number);
  return Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)
    ? new Intl.DateTimeFormat("ar", { day: "numeric", month: "numeric", year: "numeric" }).format(new Date(year, month - 1, day))
    : "تاريخ غير صالح";
}

function appointmentType(appointment) {
  if (appointment?.kind === "theoryExam" || appointment?.id?.endsWith(":theoretical-exam")) return "theoryExam";
  if (appointment?.kind === "practicalExam" || appointment?.id?.endsWith(":practical-exam")) return "practicalExam";
  return "personal";
}

function isUpcomingDate(date) {
  return Boolean(date) && date >= new Date().toISOString().slice(0, 10);
}

function formatAppointmentTime(time) {
  if (!time) return "";
  const [hours, minutes] = time.split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return "";
  return new Intl.DateTimeFormat("ar", { hour: "numeric", minute: "2-digit" })
    .format(new Date(2000, 0, 1, hours, minutes));
}

function appointmentDateTimeKey(appointment) {
  return `${appointment.date || "9999-99-99"}T${appointment.time || "99:99"}`;
}

function appointmentTitle(appointment) {
  if (appointmentType(appointment) === "theoryExam") return "الامتحان النظري";
  if (appointmentType(appointment) === "practicalExam") return "الامتحان العملي";
  return appointment.title;
}

function appointmentKind(appointment) {
  if (appointmentType(appointment) === "theoryExam") return "نظري";
  if (appointmentType(appointment) === "practicalExam") return "عملي";
  return "حدث شخصي";
}

function sortAppointments(appointments) {
  return [...appointments].sort((left, right) => (left.date ? 0 : 1) - (right.date ? 0 : 1)
    || appointmentDateTimeKey(left).localeCompare(appointmentDateTimeKey(right)));
}

function renderAppointmentRow(appointment, subject = null, showSubject = false, rowClass = "") {
  const type = appointmentType(appointment);
  if (subject && type !== "personal") {
    const past = !isUpcomingDate(appointment.date);
    const outcomeClass = appointment.examOutcome === "submitted"
      ? " exam-outcome-submitted"
      : appointment.examOutcome === "failed" ? " exam-outcome-failed" : "";
    const outcomeLabel = appointment.examOutcome === "submitted"
      ? "قدّمتها"
      : appointment.examOutcome === "failed" ? "رسبت" : "";
    return `<li class="appointment-row ${rowClass} exam-appointment-row appointment-${type}${past ? " is-past" : ""}${outcomeClass}">
      <div class="appointment-row-main exam-row-columns">
        <strong class="exam-subject-name"><span class="exam-subject-label">${escapeHTML(subject.name)}</span>${outcomeLabel ? `<span class="exam-outcome-tag">${outcomeLabel}</span>` : ""}</strong>
        <div class="exam-date-column">
          <span class="appointment-date"><span class="exam-date-icon">${iconCalendar()}</span>${formatAppointmentDate(appointment.date)}</span>
          ${appointment.date && dateDifference(new Date().toISOString().slice(0, 10), appointment.date) >= 0 ? renderAppointmentCountdown(appointment.date) : ""}
        </div>
        <span class="appointment-time">🕒 ${formatAppointmentTime(appointment.time) || "لم يُحدد الوقت"}</span>
        ${(appointment.details || appointment.location) ? `<div class="exam-details-cell"><button class="exam-details-toggle" type="button" data-action="toggle-exam-details" aria-expanded="false">تفاصيل <span aria-hidden="true">⌄</span></button><div class="exam-details" hidden>${appointment.details ? `<span>الملاحظات: ${escapeHTML(appointment.details)}</span>` : ""}${appointment.location ? `<span>المكان: ${escapeHTML(appointment.location)}</span>` : ""}</div></div>` : ""}
      </div>
      <div class="appointment-actions" aria-label="إجراءات الامتحان">
        <button class="icon-button" type="button" data-action="view-subject" data-id="${escapeHTML(subject.id)}" aria-label="الانتقال إلى المادة" title="الانتقال إلى المادة">${iconArrow()}</button>
        <button class="icon-button" type="button" data-action="edit-appointment" data-id="${escapeHTML(appointment.id)}" aria-label="تعديل الامتحان" title="تعديل الامتحان">${iconEdit()}</button>
        <button class="icon-button danger-text" type="button" data-action="delete-appointment" data-id="${escapeHTML(appointment.id)}" aria-label="حذف الامتحان" title="حذف الامتحان">${iconTrash()}</button>
      </div>
    </li>`;
  }

  return `<li class="appointment-row appointment-${type}"><span class="appointment-icon" aria-hidden="true">${type === "personal" ? "◆" : type === "theoryExam" ? "▤" : "⚗"}</span><div class="appointment-row-main"><div class="appointment-row-title"><strong>${escapeHTML(appointmentTitle(appointment))}</strong><span class="appointment-kind">${appointmentKind(appointment)}</span></div>${showSubject && subject ? `<span class="appointment-subject">${escapeHTML(subject.name)}</span>` : ""}<span class="appointment-date">${formatAppointmentDate(appointment.date)}${formatAppointmentTime(appointment.time) ? ` · ${formatAppointmentTime(appointment.time)}` : ""}</span>${appointment.details ? `<p>${escapeHTML(appointment.details)}</p>` : ""}</div><div class="appointment-actions">${subject && type !== "personal" ? `<button class="button button-small button-secondary" type="button" data-action="view-subject" data-id="${escapeHTML(subject.id)}">عرض المادة</button>` : ""}<button class="icon-button" type="button" data-action="edit-appointment" data-id="${escapeHTML(appointment.id)}" aria-label="تعديل الحدث" title="تعديل الحدث">${iconEdit()}</button><button class="icon-button danger-text" type="button" data-action="delete-appointment" data-id="${escapeHTML(appointment.id)}" aria-label="حذف الحدث" title="حذف الحدث">${iconTrash()}</button></div></li>`;
}

function remainingDaysLabel(date) {
  const days = dateDifference(new Date().toISOString().slice(0, 10), date);
  return days === 0 ? "اليوم" : days === 1 ? "غداً" : `${numberText(days)} يوم متبقٍ`;
}

function renderAppointmentCountdown(date) {
  const days = dateDifference(new Date().toISOString().slice(0, 10), date);
  if (days < 0) return "";
  if (days === 0) {
    return `<span class="exam-days-remaining is-today"><span class="exam-days-caption">موعد الامتحان</span><strong>اليوم</strong></span>`;
  }
  const unit = days === 1 ? "يوم" : "أيام";
  return `<span class="exam-days-remaining" aria-label="باقي ${numberText(days)} ${unit} على الامتحان"><span class="exam-days-caption">باقي</span><strong>${numberText(days)}</strong><span class="exam-days-unit">${unit}</span></span>`;
}

function renderExamSummaryCard(label, appointment, icon, tone) {
  if (!appointment) {
    return `<article class="exam-summary-card ${tone}"><span class="exam-summary-icon" aria-hidden="true">${icon}</span><div><span>${label}</span><strong>لا توجد امتحانات قادمة</strong></div></article>`;
  }
  const subject = getSubject(appointment.subjectId);
  return `<article class="exam-summary-card ${tone}"><span class="exam-summary-icon" aria-hidden="true">${icon}</span><div><span>${label}</span><p class="exam-summary-content"><strong>${escapeHTML(subject?.name || "مادة غير معروفة")}</strong><small><span class="exam-date-icon">${iconCalendar()}</span>${formatAppointmentDate(appointment.date)}</small></p></div></article>`;
}

function dateDifference(left, right) {
  const [ly, lm, ld] = left.split("-").map(Number);
  const [ry, rm, rd] = right.split("-").map(Number);
  return Math.round((Date.UTC(ry, rm - 1, rd) - Date.UTC(ly, lm - 1, ld)) / 86400000);
}

function renderScheduleSection(subject, expanded) {
  const appointments = sortAppointments(state.appointments.filter((appointment) => appointment.subjectId === subject.id));
  return `<section class="schedule-subject ${expanded ? "is-expanded" : ""}"><button class="schedule-subject-heading" type="button" data-action="toggle-schedule-subject" aria-expanded="${expanded}"><span><strong>${escapeHTML(subject.name)}</strong><small>${numberText(appointments.filter((appointment) => appointment.date).length)} مواعيد قادمة</small></span><span class="schedule-chevron" aria-hidden="true">⌄</span></button><div class="schedule-subject-content"${expanded ? "" : " hidden"}>${appointments.length ? `<ul class="appointment-list">${appointments.map(renderAppointmentRow).join("")}</ul>` : `<div class="inline-empty">لا توجد مواعيد بعد.</div>`}<button class="button button-small button-secondary" type="button" data-action="add-appointment" data-subject-id="${escapeHTML(subject.id)}">+ إضافة موعد</button></div></section>`;
}

function sortSubjectsByNextAppointment(subjects) {
  const today = new Date().toISOString().slice(0, 10);
  const nextDate = (subject) => {
    const dates = state.appointments
      .filter((appointment) => appointment.subjectId === subject.id && appointment.date)
      .map((appointment) => appointment.date)
      .sort();
    return dates.find((date) => date >= today) || dates[0] || "";
  };
  return [...subjects].sort((left, right) => {
    const leftDate = nextDate(left);
    const rightDate = nextDate(right);
    return (leftDate ? 0 : 1) - (rightDate ? 0 : 1) || leftDate.localeCompare(rightDate);
  });
}

function renderSchedules(subjectId = null) {
  const selectedSubject = subjectId ? getSubject(subjectId) : null;
  const visible = selectedSubject ? state.appointments.filter((item) => item.subjectId === selectedSubject.id) : state.appointments;
  const exams = visible.filter((item) => appointmentType(item) !== "personal" && item.date);
  const upcomingExams = exams.filter((item) => isUpcomingDate(item.date));
  const examList = (type) => {
    const list = sortAppointments(exams.filter((item) => appointmentType(item) === type));
    if (!list.length) return `<div class="exam-empty"><span class="exam-empty-icon" aria-hidden="true">${type === "theoryExam" ? iconBook() : iconLecture("practical")}</span><strong>لا توجد امتحانات مجدولة</strong></div>`;
    return `<ul class="appointment-list">${list.map((item, index) => {
      const subject = getSubject(item.subjectId);
      const next = list[index + 1];
      const gap = next ? dateDifference(item.date, next.date) : null;
      return `${renderAppointmentRow(item, subject, true, "exam-list-item")}${gap === null ? "" : `<div class="exam-gap" aria-label="${gap === 0 ? "نفس اليوم" : `${numberText(gap)} ${gap === 1 ? "يوم فاصل" : "أيام فاصلة"}`}"><span class="exam-gap-content"><strong>${numberText(gap)}</strong><span>${gap === 0 ? "نفس اليوم" : gap === 1 ? "يوم فاصل" : "أيام فاصلة"}</span></span></div>`}`;
    }).join("")}</ul>`;
  };
  const orderedExams = sortAppointments(upcomingExams);
  const nearest = orderedExams[0];
  const nextTheory = orderedExams.find((item) => appointmentType(item) === "theoryExam");
  const nextPractical = orderedExams.find((item) => appointmentType(item) === "practicalExam");
  return `<section class="page-view schedules-view" aria-labelledby="schedule-title"><a class="back-link" href="#dashboard" data-route="dashboard"><span aria-hidden="true">←</span> العودة إلى رحلتي الدراسية</a><header class="page-heading"><div><h1 id="schedule-title">${selectedSubject ? `جدول ${escapeHTML(selectedSubject.name)}` : "جدول الامتحانات"}</h1></div><button class="button button-primary" type="button" data-action="add-appointment" data-subject-id="${selectedSubject?.id || ""}">+ إضافة امتحان</button></header><section class="exam-summary-grid">${renderExamSummaryCard("أقرب امتحان قادم", nearest, "◆", "summary-next")}${renderExamSummaryCard("أقرب امتحان نظري", nextTheory, "▣", "summary-theory")}${renderExamSummaryCard("أقرب امتحان عملي", nextPractical, "⚒", "summary-practical")}</section><div class="exam-columns"><section class="exam-group"><h2><span aria-hidden="true">▣</span> الامتحانات النظرية</h2>${examList("theoryExam")}</section><section class="exam-group"><h2><span aria-hidden="true">⚒</span> الامتحانات العملية</h2>${examList("practicalExam")}</section></div></section>`;
}

function renderExamOutcomePicker(appointment) {
  const choices = [
    { value: "submitted", symbol: "✓", label: "قدّمت الامتحان" },
    { value: "failed", symbol: "✕", label: "رسبت بالامتحان" }
  ];
  return `<div class="exam-outcome-picker" role="group" aria-label="حالة ${appointmentKind(appointment)}">
    ${choices.map((choice) => `<button class="exam-outcome-option outcome-${choice.value} ${appointment.examOutcome === choice.value ? "is-selected" : ""}" type="button" data-action="set-exam-outcome" data-id="${escapeHTML(appointment.id)}" data-status="${choice.value}" aria-label="${choice.label}" aria-pressed="${appointment.examOutcome === choice.value}" title="${choice.label}">
      <span class="exam-outcome-symbol" aria-hidden="true">${choice.symbol}</span>
    </button>`).join("")}
  </div>`;
}


function renderExamCountdown(subjectId) {
  const today = new Date().toISOString().slice(0, 10);
  const exams = state.appointments.filter((item) =>
    item.subjectId === subjectId && appointmentType(item) !== "personal" && item.date
  );
  if (!exams.length) return "";

  const byType = ["theoryExam", "practicalExam"]
    .map((type) => {
      const typeExams = sortAppointments(exams.filter((item) => appointmentType(item) === type));
      const dueWithoutOutcome = typeExams.find((item) => item.date <= today && !item.examOutcome);
      const upcoming = typeExams.find((item) => item.date > today);
      const latestRecorded = [...typeExams]
        .filter((item) => ["submitted", "failed"].includes(item.examOutcome))
        .sort((left, right) => right.date.localeCompare(left.date))[0];
      return dueWithoutOutcome || upcoming || latestRecorded || null;
    })
    .filter(Boolean);

  if (!byType.length) return "";

  const badges = byType.map((item) => {
    const days = dateDifference(today, item.date);
    const typeClass = `countdown-${appointmentType(item)}`;

    if (item.examOutcome || days <= 0) {
      const outcomeClass = item.examOutcome ? ` exam-outcome-badge outcome-${item.examOutcome}` : " exam-countdown-due";
      return `<div class="exam-countdown-badge ${typeClass}${outcomeClass}">
        <span class="exam-countdown-label">${appointmentKind(item)}</span>
        ${renderExamOutcomePicker(item)}
      </div>`;
    }

    const unit = days === 1 ? "يوم متبقٍ" : "أيام متبقية";
    return `<div class="exam-countdown-badge ${typeClass}">
      <span class="exam-countdown-label">${appointmentKind(item)}</span>
      <strong class="exam-countdown-number">${numberText(days)}</strong>
      <span class="exam-countdown-unit">${unit}</span>
    </div>`;
  }).join("");

  return `<aside class="exam-countdown" aria-label="العد التنازلي وحالة الامتحانات">${badges}</aside>`;
}

function renderLegacyNotice() {
  if (!state.legacyRecords.length) return "";
  return `<aside class="legacy-notice" role="note"><div><strong>احتفظنا ببعض البيانات القديمة بأمان.</strong><p>تعذّر تصنيف ${numberText(state.legacyRecords.length)} سجل قديم كمحاضرات نظرية/عملية أو تعيين حالة دراسة موثوقة. صدّر الأرشيف لمراجعته واستعادته يدوياً.</p></div><button class="button button-secondary button-small" type="button" data-action="export-legacy">تصدير الأرشيف</button></aside>`;
}

function renderPageFooter() {
  return `<footer class="dashboard-footer"><span>StudyFlow</span><span>بياناتك محفوظة محلياً في هذا المتصفح ولا تتم مزامنتها مع أجهزة أخرى.</span></footer>`;
}

function renderTimoActivityItems() {
  const labels = {
    set_lecture_status: "تغيير حالة محاضرة", set_subject_grade: "تعديل علامة",
    delete_subject: "حذف مادة", add_exam: "إضافة امتحان", add_lecture: "إضافة محاضرة",
    delete_lecture: "حذف محاضرة", update_exam: "تعديل امتحان", delete_exam: "حذف امتحان", batch: "مجموعة عمليات"
  };
  const statuses = { completed: "تم", failed: "فشل", cancelled: "أُلغي", partial: "اكتمل جزئياً" };
  const entries = loadAIActivity().slice().reverse().slice(0, 15);
  if (!entries.length) return '<p class="timo-activity-empty">لم ينفذ تيمو أي عمليات بعد.</p>';
  return `<ul class="timo-activity-list">${entries.map((item) => `<li><div><strong>${escapeHTML(labels[item.action] || item.action)}</strong><small>${escapeHTML(item.message || "")}</small></div><span class="timo-activity-status status-${escapeHTML(item.status)}">${escapeHTML(statuses[item.status] || item.status)}</span><time>${escapeHTML(new Date(item.at).toLocaleString("ar"))}</time></li>`).join("")}</ul>`;
}

function renderTimoActivityPanel() {
  return `<details class="timo-activity-panel"><summary>سجل نشاط تيمو</summary><div id="timo-activity-content">${renderTimoActivityItems()}</div></details>`;
}

function refreshTimoActivityPanel() {
  const content = document.querySelector("#timo-activity-content");
  if (content) content.innerHTML = renderTimoActivityItems();
}

function renderTimoPage() {
  return `<section class="page-view timo-page" aria-labelledby="timo-page-title">
    <header class="page-heading timo-page-heading"><div><p class="eyebrow">StudyFlow AI</p><h1 id="timo-page-title">المساعد الذكي <span class="timo-name-badge timo-page-badge">Timo</span></h1><p class="page-subtitle">اسأل عن تقدمك، محاضراتك، مواعيدك، أو اطلب تنفيذ إجراء داخل StudyFlow.</p></div></header>
    ${renderTimoChat()}
    ${renderTimoActivityPanel()}
    ${renderPageFooter()}
  </section>`;
}

function renderDashboard() {
  const empty = state.subjects.length === 0;
  const cards = state.subjects.map((subject, index) => renderSubjectCard(subject, index)).join("");
  return `<section class="page-view dashboard-view" id="dashboard" aria-labelledby="page-title">
    <header class="page-heading dashboard-page-heading"><h1 id="page-title">الرحلة الدراسية</h1><button class="button button-secondary dashboard-import-shortcut" type="button" data-action="${state.importRootHandle ? "import-directory-files" : "link-import-directory"}" ${!state.importSupported || folderImportInProgress ? "disabled" : ""}><span aria-hidden="true">⇧</span><span>${state.importRootHandle ? "استيراد الملفات" : "ربط مجلد الاستيراد"}</span></button></header>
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


function renderDatabaseBackupTools() {
  return `<section class="settings-panel" aria-labelledby="backup-settings-heading">
    <div class="settings-panel-heading">
      <div><p class="eyebrow">حماية بياناتك</p><h2 id="backup-settings-heading">النسخ الاحتياطي</h2><p class="section-description">نزّل نسخة كاملة أو استعد بياناتك من ملف سابق.</p></div>
    </div>
    <div class="database-backup-tools">
      <div class="database-backup-copy"><strong>نسخة احتياطية لبياناتك</strong><span>تشمل المواد والمحاضرات والدرجات والمواعيد والمرفقات. عند الاستعادة ستحتاج ربط مجلد الملفات مجدداً.</span></div>
      <div class="database-backup-actions">
        <button class="button button-secondary button-small" type="button" data-action="export-database-backup">تنزيل نسخة احتياطية</button>
        <button class="button button-secondary button-small" type="button" data-action="choose-database-backup">استعادة نسخة</button>
        <input class="visually-hidden" type="file" accept=".json,application/json" data-database-backup-file aria-label="اختيار ملف النسخة الاحتياطية">
      </div>
    </div>
  </section>`;
}

function renderFolderImportTools() {
  return `<section class="settings-panel" aria-labelledby="folder-import-settings-heading">
    <div class="settings-panel-heading">
      <div><p class="eyebrow">ملفات المحاضرات</p><h2 id="folder-import-settings-heading">استيراد الملفات من المجلد</h2><p class="section-description">اربط مجلد StudyFlow Inbox مرة واحدة، ثم استورد ملفات المحاضرات إلى التخزين المحلي.</p></div>
    </div>
    <section class="folder-import-tools" aria-label="استيراد ملفات المحاضرات">
      <div class="folder-import-heading">
        <div class="folder-import-copy">
          <strong>مجلد StudyFlow Inbox</strong>
          <span>ينشئ StudyFlow مجلدات الأقسام الظاهرة فقط، ويحافظ على 15 مجلداً في كل قسم مفعّل. عند إخفاء قسم تُحذف مجلداته الفارغة فقط؛ أي مجلد يحتوي ملفات يبقى كما هو ولا يتم استيراده حتى تعيد إظهار القسم.</span>
          <small>${state.importDirectoryName ? `المجلد المرتبط: ${escapeHTML(state.importDirectoryName)}` : "لم يتم ربط مجلد بعد."}</small>
          <small>المسار: المادة ← الدكتور/المكتبات ← نظري/عملي ← محاضرة 1–15، بحسب الأقسام الظاهرة.</small>
          <small>كل مجلد محاضرة يجب أن يحتوي ملفاً واحداً فقط. لن يتم استبدال أي مرفق موجود أو حذف ملفات المصدر.</small>
        </div>
        <div class="folder-import-actions">
          <button class="button button-secondary button-small" type="button" data-action="link-import-directory" ${!state.importSupported || folderImportInProgress ? "disabled" : ""}>${state.importDirectoryName ? "تغيير المجلد" : "ربط مجلد الملفات"}</button>
          <button class="button button-secondary button-small" type="button" data-action="sync-import-directory" ${!state.importSupported || !state.importDirectoryName || folderImportInProgress ? "disabled" : ""}>مزامنة المجلدات</button>
          <button class="button button-primary button-small" type="button" data-action="import-directory-files" ${!state.importSupported || !state.importDirectoryName || folderImportInProgress ? "disabled" : ""}>استيراد الملفات</button>
        </div>
      </div>
      ${!state.importSupported ? '<p class="folder-import-unsupported">هذه الميزة تحتاج Chrome أو Edge على الكمبيوتر، ولا تعمل من متصفح الهاتف.</p>' : ""}
      ${state.importReport ? renderFolderImportReport(state.importReport) : ""}
    </section>
  </section>`;
}


function renderStorageTools() {
  return `<section class="storage-tools" aria-labelledby="storage-tools-title">
    <div class="section-heading"><div><p class="eyebrow">المساحة والملفات</p><h2 id="storage-tools-title">إدارة التخزين</h2><p class="section-description">تقديرات المتصفح وأحجام المرفقات والنصوص المستخرجة. لا يتم حذف أي ملف من هنا تلقائياً.</p></div><div class="storage-actions"><button class="button button-secondary button-small" type="button" data-action="refresh-storage-report">تحديث الإحصائيات</button><button class="button button-secondary button-small" type="button" data-action="request-persistent-storage">طلب حماية التخزين</button><button class="button button-secondary button-small" type="button" data-action="clear-extracted-content">حذف النصوص المستخرجة</button></div></div>
    <div id="storage-report" class="storage-report" aria-live="polite"><p>اضغط «تحديث الإحصائيات» لقراءة تقديرات التخزين الحالية.</p></div>
  </section>`;
}

async function requestPersistentStorage() {
  if (!navigator.storage?.persist) {
    showNotice("هذا المتصفح لا يدعم طلب حماية التخزين الدائم.", true);
    return;
  }
  try {
    const granted = await navigator.storage.persist();
    showNotice(granted ? "وافق المتصفح على حماية بيانات StudyFlow من الإزالة التلقائية." : "لم يمنح المتصفح صلاحية التخزين الدائم. احتفظ بنسخة احتياطية دورية.", !granted);
    await refreshStorageReport();
  } catch (error) {
    showNotice(error.message || "تعذّر طلب حماية التخزين.", true);
  }
}

async function clearExtractedContent() {
  const report = await getStorageReport().catch(() => null);
  if (!report?.extractedDocuments) {
    showNotice("لا توجد نصوص مستخرجة لحذفها.");
    return;
  }
  if (!confirm("حذف جميع النصوص المستخرجة من ملفات المحاضرات؟ لن تُحذف ملفات PDF الأصلية، ويمكن استخراج النصوص مجدداً عند الحاجة.")) return;
  try {
    await clearLectureContents();
    showNotice("تم حذف النصوص المستخرجة فقط. بقيت ملفات المحاضرات الأصلية كما هي.");
    await refreshStorageReport();
  } catch (error) {
    showNotice(error.message || "تعذّر حذف النصوص المستخرجة.", true);
  }
}

async function refreshStorageReport() {
  const output = document.querySelector("#storage-report");
  if (!output) return;
  output.textContent = "جارٍ فحص أحجام التخزين...";
  try {
    const report = await getStorageReport();
    const largest = report.largestFiles.length
      ? `<ul class="storage-largest-list">${report.largestFiles.map((file) => `<li><span>${escapeHTML(file.fileName || "ملف بلا اسم")} <small>${escapeHTML(file.category)}</small></span><strong>${formatBytes(Number(file.size) || 0)}</strong></li>`).join("")}</ul>`
      : "<p>لا توجد ملفات مرفقة حالياً.</p>";
    output.innerHTML = `<div class="storage-stat-grid">
      <article><span>استهلاك المتصفح</span><strong>${escapeHTML(report.browserUsageLabel)}</strong><small>من ${escapeHTML(report.browserQuotaLabel)}</small></article>
      <article><span>أحجام الملفات الأصلية</span><strong>${escapeHTML(report.fileBytesLabel)}</strong><small>${numberText(report.filesCount)} ملف</small></article>
      <article><span>النصوص المستخرجة</span><strong>${escapeHTML(report.extractedTextLabel)}</strong><small>${numberText(report.extractedDocuments)} مستند</small></article>
      <article><span>مرشحات تكرار محتملة</span><strong>${numberText(report.duplicateCandidates)}</strong><small>اسم الملف والحجم متطابقان؛ يلزم فحص البصمة للتأكيد</small></article>
    </div>
    ${report.usagePercent === null ? "" : `<div class="storage-usage"><div><span>استخدام الحصة المقدرة</span><strong>${numberText(report.usagePercent)}٪</strong></div><progress max="100" value="${report.usagePercent}"></progress></div>`}
    <p class="storage-note">${report.persistent ? "التخزين المحلي مُعلّم كمساحة دائمة من المتصفح." : "لم يؤكد المتصفح أن التخزين دائم؛ احتفظ بنسخة احتياطية دورية."} هذه الأرقام تقديرية وقد تختلف عن المساحة الفعلية.</p>
    <h3>أكبر الملفات</h3>${largest}`;
  } catch (error) {
    output.textContent = error.message || "تعذّر قراءة إحصائيات التخزين.";
  }
}

function renderTelegramSyncTools() {
  return `<section class="folder-import-tools telegram-sync-tools" aria-labelledby="telegram-sync-heading">
    <div class="section-heading"><div><p class="eyebrow">مزامنة محلية</p><h2 id="telegram-sync-heading">مزامنة مجموعات تيليجرام</h2><p class="section-description">يفحص Timo الرسائل التي جمعتها الخدمة المحلية، ويحلل المحاضرات عبر Gemini، ثم يضيف النتائج الواضحة إلى المواد المناسبة.</p><p class="telegram-readonly-notice">وضع القراءة فقط: لا يمكن للأداة إرسال رسائل أو الرد عليها أو تعديلها أو حذفها.</p></div></div>
    <div class="telegram-sync-config">
      <label class="form-field"><span>رمز الاتصال بالخدمة المحلية</span><input id="telegram-sync-token" type="password" autocomplete="off" placeholder="${state.telegramSyncToken ? "يوجد رمز محفوظ — أدخل رمزاً جديداً لتغييره" : "أدخل LOCAL_SYNC_TOKEN من ملف telegram-sync/.env"}"></label>
      <div class="telegram-sync-actions">
        <button class="button button-secondary" type="button" data-action="save-telegram-token">حفظ الرمز</button>
        <button class="button button-primary" type="button" data-action="run-telegram-sync">مزامنة الآن</button>
        ${state.telegramSyncToken ? '<button class="text-button danger-text" type="button" data-action="clear-telegram-token">مسح الرمز</button>' : ""}
      </div>
    </div>
    <div class="telegram-chat-picker">
      <div class="telegram-chat-picker-heading">
        <div><strong>المجموعات والقنوات المسموح بمزامنتها</strong><p class="section-description">اختر فقط المجموعات التي تريد أن يقرأها StudyFlow. لن تتم قراءة المحادثات الخاصة.</p></div>
        <button class="button button-secondary" type="button" data-action="load-telegram-chats">تحميل مجموعات تيليجرام</button>
      </div>
      <div id="telegram-sync-chats" class="telegram-sync-chats" aria-live="polite">احفظ رمز الاتصال ثم حمّل قائمة المجموعات.</div>
      <button class="button button-primary" type="button" data-action="save-telegram-chats">حفظ المجموعات المختارة</button>
    </div>
    <p class="section-description">تأكد من تشغيل خدمة Telegram المحلية على اللابتوب، وضبط APP_ORIGINS في ملف .env على عنوان StudyFlow الدقيق. أول مزامنة تفحص كامل سجل المجموعات التي تختارها، بحد أقصى 150 رسالة لكل مجموعة في دورة واحدة.</p>
    <div id="telegram-sync-report" class="telegram-sync-report" role="status">لم يتم تشغيل فحص من هذه الصفحة بعد.</div>
    <div id="telegram-sync-review" class="telegram-sync-review"></div>
  </section>`;
}

function renderSettings() {
  return `<section class="page-view settings-view" id="settings" aria-labelledby="page-title">
    <header class="page-heading"><div><p class="eyebrow">إدارة StudyFlow</p><h1 id="page-title">الإعدادات</h1><p class="page-subtitle">إدارة مجلدات المحاضرات والنسخ الاحتياطية لبياناتك.</p></div><span class="heading-mark" aria-hidden="true">⚙</span></header>
    ${renderTelegramSyncTools()}
    ${renderFolderImportTools()}
    ${renderDatabaseBackupTools()}
    ${renderStorageTools()}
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
      <button class="button button-small button-secondary" type="button" data-action="add-lecture" data-type="${section.type}" data-source="${section.source}" data-subject-id="${escapeHTML(subjectId)}"><span class="button-plus" aria-hidden="true">+</span>إضافة محاضرة</button></div>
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

function renderSubjectCourseFiles(subject, files) {
  return `<section class="subject-course-files" aria-labelledby="course-files-heading">
    <div class="subject-course-files-heading"><div><p class="eyebrow">ملفات المادة</p><h2 id="course-files-heading">ملفات الدورات</h2><p class="section-description">أرفق أكثر من ملف واحتفظ بها في مكان واحد.</p></div><button class="button button-secondary button-small" type="button" data-action="choose-subject-course-file" data-subject-id="${escapeHTML(subject.id)}">إضافة ملفات</button></div>
    <input class="visually-hidden" type="file" multiple data-subject-course-file="${escapeHTML(subject.id)}" aria-label="اختيار ملفات دورات ${escapeHTML(subject.name)}">
    ${files.length ? `<ul class="subject-course-file-list">${files.map((file) => `<li><span class="subject-course-file-name">${escapeHTML(file.fileName)}</span><span class="subject-course-file-actions"><button class="text-button" type="button" data-action="open-subject-course-file" data-id="${escapeHTML(file.id)}" data-subject-id="${escapeHTML(subject.id)}">فتح</button><button class="text-button" type="button" data-action="download-subject-course-file" data-id="${escapeHTML(file.id)}" data-subject-id="${escapeHTML(subject.id)}">تنزيل</button><button class="text-button danger-text" type="button" data-action="delete-subject-course-file" data-id="${escapeHTML(file.id)}">حذف</button></span></li>`).join("")}</ul>` : `<div class="inline-empty">لا توجد ملفات دورات مرفقة.</div>`}
  </section>`;
}

function renderSubjectDetails(subject) {
  const progress = getSubjectProgress(subject.id, state.lectures);
  const courseAttachments = state.subjectCourseAttachments.filter((item) => item.subjectId === subject.id);
  const sectionSettings = getSectionSettings(subject);
  const subjectGrade = (type, label, value) => `<label class="subject-grade-badge"><span>${label}</span><input class="subject-grade-input" type="number" min="0" step="any" inputmode="decimal" value="${value ?? ""}" placeholder="—" data-subject-grade="${type}" data-subject-id="${escapeHTML(subject.id)}" aria-label="درجة ${label}"></label>`;
  const sectionPicker = ["doctor", "library"].map((source) => `<div class="lecture-section-picker-group"><strong>${source === "doctor" ? "الدكتور" : "المكتبات"}</strong>${LECTURE_SECTIONS.filter((section) => section.source === source).map((section) => `<label><input type="checkbox" data-action="toggle-lecture-section-enabled" data-section-id="${section.id}"${sectionSettings[section.id] ? " checked" : ""}>${section.label}</label>`).join("")}</div>`).join("");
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
    <header class="detail-heading"><div class="detail-title-group"><span class="detail-icon">${iconBook()}</span><div class="detail-title-copy"><div class="detail-title-row"><h1 id="detail-title">${escapeHTML(subject.name)}</h1>${renderExamCountdown(subject.id)}</div>${subject.description ? `<p class="section-description">${escapeHTML(subject.description)}</p>` : ""}</div></div><div class="subject-detail-actions"><details class="lecture-section-picker"><summary>أقسام المحاضرات</summary><div class="lecture-section-picker-menu">${sectionPicker}</div></details>${subject.code ? `<span class="subject-code">${escapeHTML(subject.code)}</span>` : ""}<button class="icon-button" type="button" data-action="edit-subject" data-id="${escapeHTML(subject.id)}" aria-label="تعديل المادة" title="تعديل المادة">${iconEdit()}</button><button class="icon-button danger-text" type="button" data-action="delete-subject" data-id="${escapeHTML(subject.id)}" aria-label="حذف المادة" title="حذف المادة">${iconTrash()}</button></div></header>
    <div class="detail-primary-action">
      <button class="button button-primary" type="button" data-action="add-lecture" data-type="theory" data-source="doctor" data-subject-id="${escapeHTML(subject.id)}"><span class="button-plus" aria-hidden="true">+</span>إضافة محاضرة</button>
      <div class="subject-grade-badges" aria-label="علامات المادة">${subjectGrade("theoryGrade", "نظري", subject.theoryGrade)}${subjectGrade("practicalGrade", "عملي", subject.practicalGrade)}</div>
    </div>
    <section class="subject-overview" aria-label="إحصاءات المادة">
      ${overviewStat("إجمالي المحاضرات", progress.total ? Math.round((progress.mastered / progress.total) * 100) : 0, progress.total, "total", "إجمالي المحاضرات")}
      ${overviewStat("محاضرات نظرية", progress.theory ? Math.round((progress.theoryMastered / progress.theory) * 100) : 0, progress.theory, "theory", "محاضرات نظرية")}
      ${overviewStat("محاضرات عملية", progress.practical ? Math.round((progress.practicalMastered / progress.practical) * 100) : 0, progress.practical, "practical", "محاضرات عملية")}
      ${LECTURE_STATUSES.map((status) => {
      const count = progress.counts[status.id] || 0;
      return `<article class="status-count ${status.color}">
        <span class="status-count-label">${status.label}</span>
        <strong>${numberText(count)}</strong>
      </article>`;
    }).join("")}
    </section>
    ${LECTURE_SECTIONS.filter((section) => sectionSettings[section.id]).map((section) => renderLectureSection(subject.id, section)).join("")}
    ${renderPdfExportSection(subject.id)}
    ${renderSubjectCourseFiles(subject, courseAttachments)}
    ${renderPageFooter()}
  </section>`;
}

function normalizeCommand(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[؟?!.،,:;ـ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function commandSubjectFromText(command) {
  const normalized = normalizeCommand(command);
  return state.subjects
    .map((subject) => ({ subject, name: normalizeCommand(subject.name) }))
    .filter((item) => item.name && normalized.includes(item.name))
    .sort((a, b) => b.name.length - a.name.length)[0]?.subject || null;
}

function commandSubjectButton(subject, label = "فتح المادة") {
  return `<button class="command-result-link" type="button" data-action="command-open-subject" data-id="${escapeHTML(subject.id)}">${escapeHTML(label)}: ${escapeHTML(subject.name)} ←</button>`;
}

function commandLectureList(lectures, emptyMessage) {
  if (!lectures.length) return `<p class="command-empty">${emptyMessage}</p>`;
  return `<ul class="command-result-list">${lectures.slice(0, 30).map((lecture) => {
    const subject = getSubject(lecture.subjectId);
    const status = LECTURE_STATUSES.find((item) => item.id === lecture.status)?.label || "غير محدد";
    return `<li><div><strong>${escapeHTML(lecture.title)}</strong><span>${escapeHTML(subject?.name || "مادة محذوفة")} · ${status}</span></div><button type="button" data-action="command-open-subject" data-id="${escapeHTML(lecture.subjectId)}">فتح</button></li>`;
  }).join("")}</ul>${lectures.length > 30 ? `<p class="command-footnote">يظهر أول 30 نتيجة من أصل ${numberText(lectures.length)}.</p>` : ""}`;
}

function executeAcademicCommand(rawCommand) {
  const command = normalizeCommand(rawCommand);
  const subject = commandSubjectFromText(command);
  const subjectLectures = subject ? getSubjectLectures(subject.id, state.lectures) : state.lectures;
  const subjectLabel = subject ? ` في مادة ${escapeHTML(subject.name)}` : "";
  const result = (title, body) => {
    const container = document.querySelector("#command-result");
    if (container) container.innerHTML = `<div class="command-result-heading"><strong>${title}</strong></div>${body}`;
  };

  if (!command) {
    result("اكتب أمراً أولاً", '<p class="command-hint">مثلاً: اعرض المحاضرات التي تحتاج مراجعة.</p>');
    return;
  }

  if (/(افتح|انتقل|اذهب).*(مادة|الماده)?/.test(command) && subject) {
    result("تم العثور على المادة", `<p>يمكنك الانتقال مباشرة إلى صفحة المادة.</p>${commandSubjectButton(subject)}`);
    return;
  }

  if (/(لم ابدا|غير مبدا|غير مبدوء|ما بديت|ما بلشت)/.test(command)) {
    const matches = subjectLectures.filter((lecture) => lecture.status === "notStarted");
    result(`محاضرات لم تبدأ بها${subjectLabel}`, commandLectureList(matches, "ممتاز! لا توجد محاضرات بهذه الحالة."));
    return;
  }

  if (/(تحتاج مراجعه|بحاجه لمراجعه|للمراجعه|مراجعه)/.test(command)) {
    const matches = subjectLectures.filter((lecture) => lecture.status === "needsReview");
    result(`محاضرات تحتاج مراجعة${subjectLabel}`, commandLectureList(matches, "لا توجد محاضرات مسجلة بحالة تحتاج مراجعة."));
    return;
  }

  if (/(غير مكتمله|المتبقيه|المتبقي|ما خلص|ما اتقنت|غير متقنه)/.test(command)) {
    const matches = subjectLectures.filter((lecture) => lecture.status !== "mastered");
    result(`المحاضرات غير المتقنة${subjectLabel}`, commandLectureList(matches, "كل المحاضرات المسجلة متقنة."));
    return;
  }

  if (/(اقرب امتحان|الامتحان القادم|امتحاني القادم)/.test(command)) {
    const upcoming = sortAppointments(state.appointments.filter((item) =>
      appointmentType(item) !== "personal" && item.date && isUpcomingDate(item.date)
      && (!subject || item.subjectId === subject.id)
    ));
    const next = upcoming[0];
    if (!next) {
      result("لا يوجد امتحان قادم", `<p>لا توجد امتحانات قادمة مسجلة${subjectLabel}.</p>`);
      return;
    }
    const owner = getSubject(next.subjectId);
    result("أقرب امتحان", `<article class="command-exam-card"><strong>${escapeHTML(owner?.name || "مادة غير معروفة")} · ${appointmentTitle(next)}</strong><span>${formatAppointmentDate(next.date)} · ${escapeHTML(formatAppointmentTime(next.time) || "لم يحدد الوقت")}</span>${owner ? commandSubjectButton(owner) : ""}</article>`);
    return;
  }

  if (/(الامتحانات القادمه|كل الامتحانات|مواعيد الامتحانات)/.test(command)) {
    const upcoming = sortAppointments(state.appointments.filter((item) =>
      appointmentType(item) !== "personal" && item.date && isUpcomingDate(item.date)
      && (!subject || item.subjectId === subject.id)
    ));
    const body = upcoming.length ? `<ul class="command-result-list">${upcoming.slice(0, 20).map((item) => {
      const owner = getSubject(item.subjectId);
      return `<li><div><strong>${escapeHTML(owner?.name || "مادة غير معروفة")} · ${appointmentTitle(item)}</strong><span>${formatAppointmentDate(item.date)} · ${escapeHTML(formatAppointmentTime(item.time) || "لم يحدد الوقت")}</span></div>${owner ? `<button type="button" data-action="command-open-subject" data-id="${escapeHTML(owner.id)}">فتح</button>` : ""}</li>`;
    }).join("")}</ul>` : '<p class="command-empty">لا توجد امتحانات قادمة مسجلة.</p>';
    result("الامتحانات القادمة", body);
    return;
  }

  if (/(ملخص|تقدمي|وضعي الدراسي)/.test(command)) {
    const progress = subject ? getSubjectProgress(subject.id, state.lectures) : getOverallProgress(state.lectures);
    const counts = getLectureCounts(subjectLectures);
    result(`ملخص التقدم${subjectLabel}`, `<div class="command-stats"><div><strong>${numberText(progress.total)}</strong><span>إجمالي المحاضرات</span></div><div><strong>${numberText(progress.mastered)}</strong><span>متقنة</span></div><div><strong>${numberText(counts.needsReview || 0)}</strong><span>تحتاج مراجعة</span></div><div><strong>${numberText(counts.notStarted || 0)}</strong><span>لم تبدأ</span></div><div><strong>${percentText(progress.percent)}</strong><span>نسبة الإتقان</span></div></div>${subject ? commandSubjectButton(subject) : ""}`);
    return;
  }

  if (/(المواد|موادي|كل المواد)/.test(command) && !subject) {
    const body = state.subjects.length ? `<ul class="command-result-list">${state.subjects.map((item) => {
      const progress = getSubjectProgress(item.id, state.lectures);
      return `<li><div><strong>${escapeHTML(item.name)}</strong><span>${numberText(progress.mastered)} من ${numberText(progress.total)} متقنة · ${percentText(progress.percent)}</span></div><button type="button" data-action="command-open-subject" data-id="${escapeHTML(item.id)}">فتح</button></li>`;
    }).join("")}</ul>` : '<p class="command-empty">لم تضف أي مادة بعد.</p>';
    result("موادك الدراسية", body);
    return;
  }

  if (/(اخر محاضره|اخر درس|اخر محاضره درستها)/.test(command)) {
    const latest = [...subjectLectures].filter((item) => item.updatedAt || item.createdAt)
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))[0];
    const owner = latest && getSubject(latest.subjectId);
    result("آخر محاضرة تم تحديثها", latest
      ? `<p><strong>${escapeHTML(latest.title)}</strong> · ${escapeHTML(owner?.name || "")}</p>${owner ? commandSubjectButton(owner) : ""}<p class="command-footnote">اعتمدنا على آخر تاريخ تحديث محفوظ للمحاضرة، وليس على سجل وقت الدراسة الفعلي.</p>`
      : '<p class="command-empty">لا توجد محاضرات مسجلة بعد.</p>');
    return;
  }

  if (/(مواد متاخره|المواد المتاخره|انقطاع عن الدراسه)/.test(command)) {
    const cutoff = Date.now() - 20 * 24 * 60 * 60 * 1000;
    const delayed = state.subjects.filter((item) => {
      const items = getSubjectLectures(item.id, state.lectures);
      if (!items.some((lecture) => lecture.status !== "mastered")) return false;
      const timestamps = items.map((lecture) => Date.parse(lecture.updatedAt || lecture.createdAt)).filter(Number.isFinite);
      return timestamps.length > 0 && Math.max(...timestamps) < cutoff;
    });
    const body = delayed.length ? `<ul class="command-result-list">${delayed.map((item) => `<li><div><strong>${escapeHTML(item.name)}</strong><span>لا يوجد تحديث لمحاضراتها منذ 20 يوماً على الأقل.</span></div><button type="button" data-action="command-open-subject" data-id="${escapeHTML(item.id)}">فتح</button></li>`).join("")}</ul>` : '<p class="command-empty">لم نعثر على مادة تنطبق عليها هذه الحالة.</p>';
    result("مواد تحتاج متابعة", body);
    return;
  }

  if (subject) {
    const matches = subjectLectures.filter((lecture) => normalizeCommand(lecture.title).includes(command));
    result(`نتائج البحث في ${escapeHTML(subject.name)}`, matches.length
      ? commandLectureList(matches, "لا توجد محاضرات مطابقة.")
      : `<p class="command-empty">لم أجد محاضرة مطابقة. يمكنك فتح المادة واستعراض محاضراتها.</p>${commandSubjectButton(subject)}`);
    return;
  }

  const matchedSubjects = state.subjects.filter((item) => normalizeCommand(item.name).includes(command));
  if (matchedSubjects.length) {
    result("مواد مطابقة لبحثك", `<ul class="command-result-list">${matchedSubjects.map((item) => `<li><div><strong>${escapeHTML(item.name)}</strong></div><button type="button" data-action="command-open-subject" data-id="${escapeHTML(item.id)}">فتح</button></li>`).join("")}</ul>`);
    return;
  }

  result("لم أفهم الأمر بعد", '<p class="command-hint">جرّب صياغة مثل: «اعرض المحاضرات التي لم أبدأ بها»، «ما أقرب امتحان؟»، أو «اعرض ملخص تقدمي في مادة ...».</p>');
}

function renderApp() {
  const isSettings = location.hash === "#settings";
  const isTimo = location.hash === "#timo";
  const isSchedule = location.hash.startsWith("#schedule");
  const subject = isSettings || isTimo ? null : getSubject(getCurrentSubjectId());
  pageContent.innerHTML = isSettings ? renderSettings()
    : isTimo ? renderTimoPage()
    : isSchedule ? renderSchedules(subject?.id) : subject ? renderSubjectDetails(subject) : renderDashboard();
  updateNavigation(Boolean(subject) && !isSchedule, isSettings, isTimo);
  if (subject && !isSchedule && !isSettings) refreshPdfExportSummaries(subject.id);
  if (location.hash === "#subjects") document.querySelector("#subjects-section")?.scrollIntoView();
  if (isSettings && state.telegramSyncToken) {
    void refreshTelegramStatusPanel(state.telegramSyncToken);
    void refreshTelegramReviewPanel(state.telegramSyncToken);
    void refreshTelegramChats(state.telegramSyncToken);
  }
}

async function loadData() {
  await openDatabase();
  let [subjects, lectures, grades, appointments, legacyRecords, welcomeDismissed, attachments, subjectCourseAttachments, importRoot] = await Promise.all([
    getSubjects(), getLectures(), getGrades(), getAppointments(), getLegacyRecords(), getSetting("timoWelcomeDismissed"),
    getLectureAttachments(), getSubjectCourseAttachments(), getSetting(IMPORT_ROOT_SETTING_KEY)
  ]);

  const sectionDefaultsApplied = await getSetting("studyFlowSectionDefaultsV1Applied");
  if (sectionDefaultsApplied !== true) {
    const initialSections = {
      "doctor-theory": true,
      "doctor-practical": false,
      "library-theory": false,
      "library-practical": false
    };
    for (const subject of subjects) {
      await updateSubject({
        ...subject,
        lectureSections: { ...initialSections },
        updatedAt: new Date().toISOString()
      });
    }
    await setSetting("studyFlowSectionDefaultsV1Applied", true);
    subjects = await getSubjects();
  }

  state.subjects = subjects;
  state.lectures = lectures;
  state.grades = grades;
  state.appointments = appointments;
  state.legacyRecords = legacyRecords;
  state.welcomeDismissed = welcomeDismissed === true;
  state.importDirectoryName = importRoot?.kind === "directory" ? importRoot.name : "";
  state.importRootHandle = importRoot?.kind === "directory" ? importRoot : null;
  state.importSupported = supportsFolderImport();
  state.telegramSyncToken = await getSetting("telegramSyncToken") || "";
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

function getExpandedLectureSections() {
  return [...pageContent.querySelectorAll(".lecture-section.is-expanded")]
    .map((section) => section.querySelector("[data-section-id]")?.dataset.sectionId)
    .filter(Boolean);
}

function restoreExpandedLectureSections(sectionIds) {
  sectionIds.forEach((sectionId) => {
    const section = pageContent.querySelector(`.lecture-section [data-section-id="${CSS.escape(sectionId)}"]`)?.closest(".lecture-section");
    const content = section?.querySelector(".lecture-section-content");
    const toggle = section?.querySelector(".lecture-section-toggle");
    if (!section || !content || !toggle) return;
    content.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    section.classList.add("is-expanded");
  });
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

let telegramSyncInProgress = false;
let telegramSyncTimer;

function normalizeTelegramText(value = "") {
  return String(value).toLocaleLowerCase("ar").replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

async function extractTelegramFileText(file) {
  const name = file.name.toLowerCase();
  if (/\.pdf$/.test(name)) return (await extractPdfText(file, { maxPages: 40, maxCharacters: 35000 })).text;
  if (/\.(txt|md|csv|json|xml)$/.test(name)) {
    if (file.size > 5 * 1024 * 1024) throw new Error("الملف النصي أكبر من حد التحليل (5 ميغابايت).");
    return (await file.text()).slice(0, 35000);
  }
  throw new Error("نوع الملف لا يدعم استخراج النص حالياً. يحتاج إلى مراجعة يدوية.");
}

function classifyTelegramLocally(message, subjectsContext) {
  const haystack = normalizeTelegramText([
    message.chatTitle, message.messageText, message.replyText,
    message.fileName, message.fileText
  ].filter(Boolean).join(" "));
  const matches = subjectsContext.filter((subject) => {
    const candidates = [subject.name, subject.code].map(normalizeTelegramText).filter((value) => value.length >= 3);
    return candidates.some((candidate) => haystack.includes(candidate));
  });
  if (matches.length !== 1) {
    return { status: "review", subjectId: "", type: "", source: "", lectureName: "", notes: "تعذّر استخدام Gemini بسبب بلوغ الحصة المجانية، ولم أتمكن من تحديد مادة واحدة بشكل مؤكد محلياً.", confidence: 0 };
  }
  const subject = matches[0];
  const explicitType = /\b(practical|lab)\b|عملي|مختبر/.test(haystack) ? "practical"
    : /\b(theory)\b|نظري/.test(haystack) ? "theory" : "";
  const sections = (subject.enabledSections || []).filter((section) =>
    !explicitType || section.type === explicitType
  );
  if (sections.length !== 1) {
    return { status: "review", subjectId: subject.id, type: "", source: "", lectureName: "", notes: "تم تحديد المادة محلياً، لكن نوع المحاضرة أو مصدرها غير واضح دون Gemini.", confidence: 0 };
  }
  const section = sections[0];
  const lectureName = String(message.fileName || "")
    .replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 180);
  if (!lectureName || normalizeTelegramText(lectureName).length < 3) {
    return { status: "review", subjectId: subject.id, type: "", source: "", lectureName: "", notes: "تم تحديد المادة، لكن اسم الملف لا يكفي لتحديد عنوان المحاضرة دون Gemini.", confidence: 0 };
  }
  return {
    status: "lecture", subjectId: subject.id, type: section.type, source: section.source,
    lectureName, notes: "تم التصنيف محلياً لأن حصة Gemini المجانية مستنفدة؛ يرجى التحقق من العنوان.",
    confidence: 0.9
  };
}

function isGeminiQuotaError(error) {
  return /quota|resource.?exhausted|rate.?limit|too many requests|429|free.?tier|limit.*(free|request|token)|الحصة|الحد المجاني/i
    .test(String(error?.message || error || ""));
}

function telegramSubjectsContext() {
  return state.subjects.map((subject) => ({
    id: subject.id,
    name: subject.name,
    description: subject.description || "",
    code: subject.code || "",
    enabledSections: LECTURE_SECTIONS.filter((section) => getSectionSettings(subject)[section.id])
      .map((section) => ({ source: section.source, type: section.type, label: section.label })),
    existingLectureCount: getSubjectLectures(subject.id, state.lectures).length,
    existingLectureExamples: getSubjectLectures(subject.id, state.lectures).slice(0, 8)
      .map((lecture) => ({ title: lecture.title, type: lecture.type, source: lectureSource(lecture) }))
  }));
}

async function hashTelegramFile(file) {
  if (!globalThis.crypto?.subtle) return "";
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function isTelegramDuplicate(entry, classification, subjectId, type, source, file) {
  if (state.lectures.some((lecture) => lecture.telegramSource?.chatId === String(entry.chat_id)
    && String(lecture.telegramSource?.messageId) === String(entry.message_id))) return true;
  const candidateName = normalizeTelegramText(classification.lectureName || "");
  if (file) {
    const fileHash = await hashTelegramFile(file);
    const candidates = state.attachments.filter((attachment) => attachment.size === file.size);
    for (const attachment of candidates) {
      const lecture = state.lectures.find((item) => item.id === attachment.lectureId);
      if (!lecture || lecture.subjectId !== subjectId || lecture.type !== type || lectureSource(lecture) !== source) continue;
      if (!fileHash) {
        if (attachment.fileName === file.name) return true;
        continue;
      }
      const stored = await getLectureAttachment(lecture.id);
      if (stored?.blob && await hashTelegramFile(stored.blob) === fileHash) return true;
    }
  }
  return Boolean(candidateName && state.lectures.some((lecture) => lecture.subjectId === subjectId
    && lecture.type === type && lectureSource(lecture) === source
    && normalizeTelegramText(lecture.description || "").includes(candidateName)));
}

async function refreshTelegramChats(token) {
  const container = document.querySelector("#telegram-sync-chats");
  if (!container) return;
  container.textContent = "جارٍ تحميل مجموعات تيليجرام…";
  try {
    const result = await getTelegramChats(token);
    const chats = result.chats || [];
    if (!chats.length) {
      container.textContent = "لم يتم العثور على مجموعات أو قنوات متاحة في الحساب.";
      return;
    }
    container.innerHTML = chats.map((chat) => `
      <label class="telegram-chat-option">
        <input type="checkbox" data-telegram-chat-id="${escapeHTML(chat.id)}" ${chat.selected ? "checked" : ""}>
        <span><strong>${escapeHTML(chat.title)}</strong><small>${chat.kind === "channel" ? "قناة" : "مجموعة"} · ${escapeHTML(chat.id)}</small></span>
      </label>`
    ).join("");
  } catch (error) {
    container.textContent = error.message || "تعذّر تحميل مجموعات تيليجرام.";
  }
}

async function refreshTelegramStatusPanel(token) {
  const report = document.querySelector("#telegram-sync-report");
  if (!report) return;
  try {
    const [status, queue] = await Promise.all([getTelegramSyncStatus(token), getTelegramQueue(token)]);
    report.textContent = status.connected
      ? `الخدمة متصلة. رسائل بانتظار التحليل: ${numberText(queue.items?.length || 0)}. عناصر للمراجعة: ${numberText(status.needs_review_items || 0)}.`
      : "الخدمة المحلية تعمل، لكن حساب تيليجرام غير متصل.";
  } catch (error) {
    report.textContent = error.message || "تعذّر الاتصال بخدمة تيليجرام المحلية.";
  }
}

async function refreshTelegramReviewPanel(token) {
  const container = document.querySelector("#telegram-sync-review");
  if (!container) return;
  try {
    const result = await getTelegramReviewQueue(token);
    const items = result.items || [];
    container.innerHTML = items.length
      ? `<strong>عناصر تحتاج مراجعة (${numberText(items.length)})</strong><ul>${items.slice(0, 12).map((item) =>
        `<li><span>${escapeHTML(item.chat_title || item.chat_id)} — ${escapeHTML(item.attachment?.name || "رسالة نصية")}</span><small>${escapeHTML(item.review_reason || item.text || "تحتاج إلى تحديد المادة والقسم.")}</small></li>`
      ).join("")}</ul>`
      : "";
  } catch (error) {
    container.textContent = error.message || "تعذّر تحميل عناصر المراجعة.";
  }
}

async function runTelegramImport(options = {}) {
  if (telegramSyncInProgress || !state.telegramSyncToken) return;
  telegramSyncInProgress = true;
  const token = state.telegramSyncToken;
  const report = document.querySelector("#telegram-sync-report");
  if (report) report.textContent = "جارٍ الاتصال بخدمة تيليجرام المحلية…";
  let imported = 0, ignored = 0, review = 0, duplicates = 0, processed = 0;
  try {
    const status = await getTelegramSyncStatus(token);
    if (!status.connected) throw new Error("خدمة تيليجرام غير متصلة بالحساب. تحقق من تشغيل الخدمة وتسجيل الدخول.");
    const queue = await getTelegramQueue(token);
    const items = (queue.items || []).slice(0, 8);
    if (!items.length) {
      if (report) report.textContent = `لا توجد رسائل بانتظار التحليل. العناصر التي تحتاج مراجعة: ${numberText(status.needs_review_items || 0)}.`;
      await refreshTelegramReviewPanel(token);
      return;
    }

    for (const entry of items) {
      try {
        const messageText = String(entry.text || "").slice(0, 12000);
        const hasLectureClue = Boolean(entry.reply_to_message_id)
          || /(محاضرة|محاضره|درس|lecture|pdf|ملف|مرفق|نظري|عملي|lab|slides|سلايدات)/i.test(`${messageText} ${entry.reply_to_text || ""} ${entry.attachment?.name || ""}`);
        if (entry.attachment?.status === "unsupported") {
          if (!hasLectureClue) {
            await acknowledgeTelegramItem(entry.id, token);
            ignored += 1; processed += 1; continue;
          }
          await markTelegramItemForReview(entry.id, "المرفق من نوع غير مدعوم حالياً، ولا يمكن قراءة محتواه تلقائياً.", token);
          review += 1; processed += 1; continue;
        }
        if (["too_large", "download_error"].includes(entry.attachment?.status)) {
          if (!hasLectureClue) {
            await acknowledgeTelegramItem(entry.id, token);
            ignored += 1; processed += 1; continue;
          }
          const reason = entry.attachment.status === "too_large"
            ? "المرفق يتجاوز حد الحجم المسموح به."
            : "حدث خطأ أثناء تنزيل المرفق من تيليجرام.";
          await markTelegramItemForReview(entry.id, reason, token);
          review += 1; processed += 1; continue;
        }
        let file = null, extractedText = "";
        if (entry.attachment?.status === "downloaded") {
          file = await downloadTelegramAttachment(entry.id, token);
          extractedText = await extractTelegramFileText(file);
        } else if (entry.attachment && entry.attachment.status !== "unavailable") {
          await markTelegramItemForReview(entry.id, "حالة المرفق غير معروفة وتحتاج إلى مراجعة.", token);
          review += 1; processed += 1; continue;
        }
        if (!file && !entry.reply_to_message_id && !/(محاضرة|محاضره|درس|lecture|pdf|ملف|مرفق|نظري|عملي|lab|slides|سلايدات)/i.test(messageText)) {
          await acknowledgeTelegramItem(entry.id, token);
          ignored += 1; processed += 1; continue;
        }
        if (!file && !messageText.trim()) {
          await markTelegramItemForReview(entry.id, "رسالة بلا نص أو مرفق قابل للتحليل.", token);
          review += 1; processed += 1; continue;
        }
        const classificationMessage = {
          chatTitle: entry.chat_title || entry.chat_id,
          messageText,
          replyText: String(entry.reply_to_text || "").slice(0, 4000),
          fileName: file?.name || entry.attachment?.name || "",
          fileText: extractedText.slice(0, 35000),
          messageDate: entry.date || ""
        };
        let classification;
        try {
          classification = await classifyTelegramLecture(classificationMessage, telegramSubjectsContext());
        } catch (error) {
          if (!isGeminiQuotaError(error)) throw error;
          classification = classifyTelegramLocally(classificationMessage, telegramSubjectsContext());
          if (classification.status !== "lecture" && report) {
            report.textContent = "حصة Gemini المجانية مستنفدة. أُبقيت الملفات غير الواضحة للمراجعة، وسيُستكمل التصنيف عند عودة الخدمة.";
          }
        }

        if (classification.status === "not_lecture") {
          await acknowledgeTelegramItem(entry.id, token);
          ignored += 1; processed += 1; continue;
        }
        const subject = state.subjects.find((item) => item.id === classification.subjectId);
        const sectionId = `${classification.source}-${classification.type}`;
        const sectionEnabled = subject && getSectionSettings(subject)[sectionId];
        if (classification.status !== "lecture" || !subject || !sectionEnabled
          || !classification.lectureName || classification.confidence < 0.82) {
          const reason = !subject ? "لم يتم تحديد مادة موجودة بشكل موثوق."
            : !sectionEnabled ? "القسم المستنتج غير مفعّل لهذه المادة."
            : !classification.lectureName ? "لم يتم استخراج اسم واضح للمحاضرة."
            : `ثقة التصنيف منخفضة (${classification.confidence}).`;
          await markTelegramItemForReview(entry.id, reason, token);
          review += 1; processed += 1; continue;
        }
        if (await isTelegramDuplicate(entry, classification, subject.id, classification.type, classification.source, file)) {
          await acknowledgeTelegramItem(entry.id, token);
          duplicates += 1; processed += 1; continue;
        }
        const now = new Date().toISOString();
        const notes = [
          classification.lectureName,
          classification.notes,
          `المصدر: تيليجرام — ${entry.chat_title || entry.chat_id}`
        ].filter(Boolean).join("\n").slice(0, 500);
        const record = {
          id: makeId(),
          subjectId: subject.id,
          title: `محاضرة ${getSubjectLectures(subject.id, state.lectures).length + 1}`,
          type: classification.type,
          source: classification.source,
          status: "notStarted",
          description: notes,
          telegramSource: { chatId: String(entry.chat_id), messageId: String(entry.message_id) },
          createdAt: nextLectureCreatedAt(subject.id),
          updatedAt: now
        };
        await addLecture(record, file || undefined);
        state.lectures.push(record);
        if (file) state.attachments.push({ lectureId: record.id, fileName: file.name, size: file.size });
        await acknowledgeTelegramItem(entry.id, token);
        imported += 1; processed += 1;
      } catch (error) {
        if (/نوع الملف|حجم الملف|حد التحليل|مراجعة يدوية|تعذّر قراءة PDF|نصاً قابلاً للاستخراج/i.test(error.message || "")) {
          await markTelegramItemForReview(entry.id, error.message, token);
          review += 1; processed += 1;
          continue;
        }
        throw error;
      }
    }
    if (imported) {
      await loadData();
      renderApp();
    }
    const summary = `تم فحص ${numberText(processed)} رسالة: أُضيفت ${numberText(imported)} محاضرة، تم تجاهل ${numberText(ignored)} رسالة غير تعليمية، تكرارات ${numberText(duplicates)}، وتحتاج مراجعة ${numberText(review)}.`;
    if (report) report.textContent = summary;
    if (!options.quiet) showNotice(summary);
    await refreshTelegramReviewPanel(token);
  } catch (error) {
    if (report) report.textContent = error.message || "تعذّرت مزامنة رسائل تيليجرام.";
    if (!options.quiet) showNotice(error.message || "تعذّرت مزامنة رسائل تيليجرام.", true);
  } finally {
    telegramSyncInProgress = false;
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
    if (state.telegramSyncToken) {
      void runTelegramImport({ quiet: true });
      clearInterval(telegramSyncTimer);
      telegramSyncTimer = setInterval(() => {
        if (document.visibilityState === "visible") void runTelegramImport({ quiet: true });
      }, 60000);
    }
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
    grade: isEdit ? "تعديل التقييم" : "إضافة تقييم",
    appointment: isEdit ? "تعديل الحدث" : "إضافة حدث"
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
  } else if (type === "appointment") {
    const eventType = appointmentType(record);
    const subjectChoices = [["", "حدث عام بدون مادة"], ...state.subjects.map((item) => [item.id, item.name])];
    fields = field("eventType", "نوع الحدث", eventType, { select: [["theoryExam", "امتحان نظري"], ["practicalExam", "امتحان عملي"], ["personal", "حدث شخصي"]] }) +
      field("subjectId", "المادة", record.subjectId || subjectId, { select: subjectChoices }) +
      field("name", "عنوان الحدث", eventType === "personal" ? record.title : appointmentTitle(record), { required: eventType === "personal", maxLength: 120 }) +
      field("date", "التاريخ", record.date, { type: "date", required: true }) +
      field("time", "الوقت (اختياري)", record.time, { type: "time" }) +
      field("location", "المكان أو القاعة (اختياري)", record.location, { maxLength: 120 }) +
      field("details", "تفاصيل إضافية (اختياري)", record.details, { maxLength: 500, multiline: true });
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
  const expandedLectureSections = getExpandedLectureSections();
  mutationInProgress = true;
  appContent.inert = true;
  appContent.setAttribute("aria-busy", "true");
  try {
    await operation();
    if (nextHash !== undefined) history.replaceState(null, "", nextHash || location.pathname + location.search);
    await loadData();
    renderApp();
    restoreExpandedLectureSections(expandedLectureSections);
    showNotice(successMessage);
    return true;
  } catch (error) {
    renderApp();
    restoreExpandedLectureSections(expandedLectureSections);
    showNotice(error.message || "لم يتم حفظ التغيير. أعد المحاولة.", true);
    return false;
  } finally {
    mutationInProgress = false;
    appContent.inert = false;
    appContent.removeAttribute("aria-busy");
  }
}

function closeDialog() {
  if (dialog.open) dialog.close();
}

function renderFolderImportReport(report) {
  const details = [
    ...report.conflicts.map((item) => `<li><strong>${escapeHTML(item.subject ? `${item.subject} — ${item.lecture}` : item.lecture)}</strong>: ${escapeHTML(item.reason)} الملفات: ${escapeHTML(item.items.join("، "))}</li>`),
    ...report.errors.map((item) => `<li><strong>${escapeHTML(item.lecture)}</strong>: ${escapeHTML(item.reason)}</li>`)
  ];
  const inspected = (report.inspectedFolders || []).map((item) => {
    const contents = item.files.length
      ? `الملفات: ${item.files.map(escapeHTML).join("، ")}`
      : "لا توجد ملفات مباشرة";
    const subfolders = item.subfolders.length
      ? ` — مجلدات فرعية: ${item.subfolders.map(escapeHTML).join("، ")}`
      : "";
    return `<li><strong>${escapeHTML(item.subject)} — ${escapeHTML(item.lecture)}</strong> ← ${escapeHTML(item.folder)}: ${contents}${subfolders}</li>`;
  });
  return `<div class="folder-import-report" role="status">
    <strong>نتيجة آخر عملية استيراد</strong>
    <div class="folder-import-stats">
      <span>المحاضرات المفحوصة: ${numberText(report.checkedLectures || 0)}</span>
      <span>الملفات المكتشفة: ${numberText(report.discoveredFiles || 0)}</span>
      <span>تم استيراد: ${numberText(report.imported)}</span>
      <span>محاضرات أُنشئت تلقائياً: ${numberText(report.createdLectures || 0)}</span>
      <span>لديها مرفق مسبقاً: ${numberText(report.alreadyAttached)}</span>
      <span>مجلدات فارغة: ${numberText(report.empty)}</span>
      <span>تعارضات: ${numberText(report.conflicts.length)}</span>
      <span>أخطاء: ${numberText(report.errors.length)}</span>
    </div>
    ${details.length ? `<details><summary>تفاصيل التجاوزات والأخطاء</summary><ul>${details.join("")}</ul></details>` : ""}
    ${inspected.length ? `<details><summary>المجلدات التي فحصها StudyFlow وأسماء الملفات التي وجدها</summary><ul>${inspected.join("")}</ul></details>` : ""}
  </div>`;
}

function requestImportWritePermission() {
  if (!state.importRootHandle || typeof state.importRootHandle.requestPermission !== "function") return null;
  try {
    return state.importRootHandle.requestPermission({ mode: "readwrite" });
  } catch (error) {
    return Promise.reject(error);
  }
}

async function linkFolderImport() {
  if (folderImportInProgress) return;
  if (state.importDirectoryName && !confirm("هل تريد تغيير مجلد الاستيراد المرتبط؟")) return;
  folderImportInProgress = true;
  try {
    const result = await linkImportDirectory(state.subjects, state.lectures);
    await loadData();
    renderApp();
    const retained = result.preservedHiddenSections?.length || 0;
    showNotice(`تم ربط المجلد «${result.name}» وإنشاء ${numberText(result.createdFolders)} مجلداً للأقسام الظاهرة.${retained ? ` أبقينا ${numberText(retained)} مجلداً مخفياً لاحتوائه على ملفات.` : ""}`);
  } catch (error) {
    if (error?.name !== "AbortError") showNotice(error.message || "تعذّر ربط مجلد الملفات.", true);
  } finally {
    folderImportInProgress = false;
    renderApp();
  }
}

async function syncFolderImportStructure() {
  if (folderImportInProgress) return;
  if (!state.importRootHandle) {
    showNotice("اربط مجلد StudyFlow Inbox أولاً.", true);
    return;
  }

  const permissionRequest = requestImportWritePermission();
  folderImportInProgress = true;
  renderApp();
  showNotice("جارٍ مزامنة مجلدات الأقسام الظاهرة...");
  try {
    const result = await syncImportDirectory(
      state.importRootHandle,
      state.subjects,
      state.lectures,
      permissionRequest
    );
    const retained = result.preservedHiddenSections?.length || 0;
    showNotice(`تمت مزامنة مجلدات الأقسام الظاهرة. أُنشئ ${numberText(result.createdFolders)} مجلداً جديداً.${retained ? ` أبقينا ${numberText(retained)} مجلداً مخفياً لاحتوائه على ملفات.` : ""}`);
  } catch (error) {
    showNotice(error.message || "تعذّرت مزامنة مجلدات الاستيراد.", true);
  } finally {
    folderImportInProgress = false;
    renderApp();
  }
}

async function runFolderImport() {
  if (folderImportInProgress) return;
  if (!state.importRootHandle) {
    showNotice("اربط مجلد StudyFlow Inbox أولاً.", true);
    return;
  }
  if (await isInboxInitialResetPending()) {
    const confirmed = confirm("سيتم تنظيف مجلد StudyFlow Inbox المرتبط بالكامل لمرة واحدة: حذف كل الملفات والمجلدات الموجودة داخله، ثم إعادة إنشاء بنية الأقسام الظاهرة و15 مجلداً لكل قسم. لن تتأثر بيانات StudyFlow أو المرفقات المحفوظة داخل المتصفح. هل تريد المتابعة؟");
    if (!confirmed) return;
  }
  folderImportInProgress = true;
  renderApp();
  showNotice("جارٍ تجهيز بنية Inbox وفحص مجلدات المحاضرات...");
  try {
    const report = await importFilesFromDirectory({
      rootHandle: state.importRootHandle,
      subjects: state.subjects,
      lectures: state.lectures,
      attachedLectureIds: state.attachments.map((item) => item.lectureId)
    });
    await loadData();
    state.importReport = report;
    renderApp();
    showNotice(`${report.inboxReset ? "تم تنظيف Inbox وإعادة بنائه. " : ""}اكتمل الاستيراد: ${numberText(report.imported)} ملف جديد، ${numberText(report.createdLectures || 0)} محاضرات أُنشئت تلقائياً، ${numberText(report.alreadyAttached)} محاضرة لديها مرفق مسبقاً، ${numberText(report.conflicts.length)} تعارضات، و${numberText(report.errors.length)} أخطاء.`);
  } catch (error) {
    showNotice(error.message || "تعذّر إكمال عملية الاستيراد.", true);
  } finally {
    folderImportInProgress = false;
    renderApp();
  }
}

async function downloadDatabaseBackup() {
  if (backupOperationInProgress) return;
  backupOperationInProgress = true;
  showNotice("جارٍ تجهيز نسخة احتياطية كاملة، وقد يستغرق ذلك بعض الوقت...");
  try {
    const backup = await createDatabaseBackup();
    const file = new Blob([JSON.stringify(backup)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `StudyFlow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showNotice(`تم تجهيز النسخة الاحتياطية وتنزيلها بنجاح (${(file.size / (1024 * 1024)).toFixed(1)} MB). احتفظ بها في مكان آمن خارج مجلد المشروع.`);
  } catch (error) {
    showNotice(error.message || "تعذّر إنشاء النسخة الاحتياطية.", true);
  } finally {
    backupOperationInProgress = false;
  }
}

async function restoreDatabaseBackupFromFile(file) {
  if (!file || backupOperationInProgress) return;
  const confirmed = confirm("تنبيه مهم: استعادة النسخة ستستبدل جميع بيانات StudyFlow الحالية على هذا المتصفح، بما فيها الملفات المرفقة. لا يمكن التراجع عن ذلك. هل أنشأت نسخة احتياطية من البيانات الحالية وتريد المتابعة؟");
  if (!confirmed) return;

  backupOperationInProgress = true;
  showNotice("جارٍ التحقق من النسخة الاحتياطية واستعادة البيانات...");
  try {
    const backup = JSON.parse(await file.text());
    const result = await restoreDatabaseBackup(backup);
    await loadData();
    renderApp();
    showNotice(`تمت الاستعادة بنجاح: ${numberText(result.restoredRecords)} سجل من ${numberText(result.restoredStores)} أقسام.`);
  } catch (error) {
    showNotice(error.message || "تعذّرت استعادة النسخة الاحتياطية. لم يتم اعتماد التغييرات غير المكتملة.", true);
  } finally {
    backupOperationInProgress = false;
  }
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

async function openSubjectCourseFile(subjectId, fileId) {
  await openStoredFile(
    async () => (await getSubjectCourseFiles(subjectId)).find((file) => file.id === fileId),
    "جارٍ فتح ملف الدورات",
    "لم يتم العثور على ملف الدورات لهذه المادة في قاعدة البيانات.",
    "تعذّر فتح ملف الدورات من التخزين المحلي."
  );
}

async function downloadSubjectCourseFile(subjectId, fileId) {
  const attachment = (await getSubjectCourseFiles(subjectId)).find((file) => file.id === fileId);
  if (!attachment?.blob) {
    showNotice("لم يتم العثور على ملف الدورات.", true);
    return;
  }
  const url = URL.createObjectURL(attachment.blob);
  openedFileUrls.add(url);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = attachment.fileName;
  anchor.click();
  setTimeout(() => {
    openedFileUrls.delete(url);
    URL.revokeObjectURL(url);
  }, 60000);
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

document.addEventListener("click", async (event) => {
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
  const suggestion = event.target.closest("[data-command-suggestion]");
  if (suggestion) {
    const input = document.querySelector("#command-input");
    if (input) {
      input.value = suggestion.dataset.commandSuggestion;
      document.querySelector("#command-form")?.requestSubmit();
    }
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id, type, source, subjectId } = button.dataset;
  if (action === "load-telegram-chats") {
    if (!state.telegramSyncToken) { showNotice("احفظ رمز الاتصال أولاً.", true); return; }
    await refreshTelegramChats(state.telegramSyncToken);
    return;
  }
  if (action === "save-telegram-chats") {
    if (!state.telegramSyncToken) { showNotice("احفظ رمز الاتصال أولاً.", true); return; }
    const selected = [...document.querySelectorAll("[data-telegram-chat-id]:checked")]
      .map((input) => input.dataset.telegramChatId).filter(Boolean);
    try {
      const result = await saveTelegramChatSelection(selected, state.telegramSyncToken);
      showNotice(`تم حفظ ${numberText(result.selected_count || 0)} مجموعة/قناة. ستبدأ المزامنة من كامل سجلها المتاح.`);
      await refreshTelegramStatusPanel(state.telegramSyncToken);
      await refreshTelegramChats(state.telegramSyncToken);
    } catch (error) {
      showNotice(error.message || "تعذّر حفظ المجموعات المختارة.", true);
    }
    return;
  }
  if (action === "save-telegram-token") {
    const input = document.querySelector("#telegram-sync-token");
    const token = input?.value.trim() || "";
    if (!token) { showNotice("أدخل رمز الاتصال أولاً.", true); return; }
    await setSetting("telegramSyncToken", token);
    state.telegramSyncToken = token;
    input.value = "";
    showNotice("تم حفظ رمز الاتصال محلياً في قاعدة بيانات StudyFlow.");
    void refreshTelegramChats(token);
    void refreshTelegramStatusPanel(token);
    void runTelegramImport({ quiet: true });
    clearInterval(telegramSyncTimer);
    telegramSyncTimer = setInterval(() => {
      if (document.visibilityState === "visible") void runTelegramImport({ quiet: true });
    }, 60000);
    return;
  }
  if (action === "clear-telegram-token") {
    if (!confirm("مسح رمز الاتصال المحلي؟ لن يستطيع StudyFlow الوصول إلى خدمة المزامنة حتى تحفظ الرمز مجدداً.")) return;
    await setSetting("telegramSyncToken", "");
    state.telegramSyncToken = "";
    clearInterval(telegramSyncTimer);
    renderApp();
    showNotice("تم مسح رمز الاتصال المحلي.");
    return;
  }
  if (action === "run-telegram-sync") {
    const input = document.querySelector("#telegram-sync-token");
    if (input?.value.trim()) {
      showNotice("احفظ الرمز أولاً ثم ابدأ المزامنة.", true);
      return;
    }
    void runTelegramImport();
    return;
  }
  if (action === "clear-timo-chat") {
    if (!window.confirm("هل أنت متأكد من حذف سجل محادثة تيمو بالكامل؟ لا يمكن التراجع عن هذا الإجراء.")) return;
    clearChatHistory(chatHistory);
    renderChatMessages();
    return;
  }
  if (action === "open-command-center") {
    navigateTo("timo");
    renderApp();
    document.querySelector("#command-input")?.focus();
    return;
  }
  if (action === "close-command-center") {
    document.querySelector("#command-dialog")?.close();
    return;
  }
  if (action === "command-open-subject") {
    document.querySelector("#command-dialog")?.close();
    navigateTo(`subject=${encodeURIComponent(id)}`);
    renderApp();
    return;
  }
  if (action === "edit-lecture" || action === "delete-lecture" || action === "open-lecture-file" || action === "download-lecture-file") {
    button.closest(".lecture-menu")?.removeAttribute("open");
  }
  if (action === "set-exam-outcome") {
    if (mutationInProgress) return;
    const appointment = getRecord("appointment", id);
    const selectedOutcome = button.dataset.status;
    const today = new Date().toISOString().slice(0, 10);
    if (!appointment || appointmentType(appointment) === "personal"
      || !["submitted", "failed"].includes(selectedOutcome) || appointment.date > today) {
      showNotice("يمكن تسجيل حالة الامتحان ابتداءً من يوم الامتحان.", true);
      renderApp();
      return;
    }
    const outcome = appointment.examOutcome === selectedOutcome ? null : selectedOutcome;
    const updatedAppointment = {
      ...appointment,
      examOutcome: outcome,
      updatedAt: new Date().toISOString()
    };
    const message = outcome === "submitted"
      ? "تم تسجيل أنك قدّمت الامتحان."
      : outcome === "failed" ? "تم تسجيل حالة الرسوب." : "تم إلغاء تحديد حالة الامتحان.";
    runMutation(() => updateAppointment(updatedAppointment), message);
  }
  else if (action === "link-import-directory") {
    void linkFolderImport();
  } else if (action === "sync-import-directory") {
    void syncFolderImportStructure();
  } else if (action === "import-directory-files") {
    void runFolderImport();
  } else if (action === "refresh-storage-report") void refreshStorageReport();
  else if (action === "request-persistent-storage") void requestPersistentStorage();
  else if (action === "clear-extracted-content") void clearExtractedContent();
  else if (action === "export-database-backup") downloadDatabaseBackup();
  else if (action === "choose-database-backup") pageContent.querySelector("[data-database-backup-file]")?.click();
  else if (action === "close-dialog") closeDialog();
  else if (action === "choose-attachment") form.elements.namedItem("attachment")?.click();
  else if (action === "choose-subject-course-file") pageContent.querySelector(`[data-subject-course-file="${CSS.escape(subjectId)}"]`)?.click();
  else if (action === "open-subject-course-file") openSubjectCourseFile(subjectId, id);
  else if (action === "download-subject-course-file") downloadSubjectCourseFile(subjectId, id);
  else if (action === "delete-subject-course-file") {
    const file = state.subjectCourseAttachments.find((item) => item.id === id);
    if (file && confirm(`حذف الملف «${file.fileName}»؟`)) {
      runMutation(() => deleteSubjectCourseFile(id), "تم حذف ملف الدورات.");
    }
  }
  else if (action === "clear-selected-attachment") {
    form.elements.namedItem("attachment").value = "";
    updateAttachmentControls();
  }
  else if (action === "open-lecture-file") openLectureFile(id);
  else if (action === "download-lecture-file") downloadLectureFile(id);
  else if (action === "export-lecture-pdfs") exportSubjectLecturesPdf(subjectId, type);
  else if (action === "add-subject") openRecordDialog("subject");
  else if (action === "add-appointment") openRecordDialog("appointment", {}, subjectId);
  else if (action === "toggle-exam-details") {
    const details = button.closest(".exam-appointment-row")?.querySelector(".exam-details");
    if (details) {
      details.hidden = !details.hidden;
      button.setAttribute("aria-expanded", String(!details.hidden));
    }
  }
  else if (action === "view-subject") {
    navigateTo(`subject=${encodeURIComponent(id)}`);
    renderApp();
  }
  else if (action === "edit-appointment") {
    const appointment = getRecord("appointment", id);
    if (appointment) openRecordDialog("appointment", { ...appointment, title: appointmentTitle(appointment) });
  } else if (action === "delete-appointment") {
    const appointment = getRecord("appointment", id);
    if (appointment && confirm(`حذف الموعد «${appointmentTitle(appointment)}»؟ لا يمكن التراجع عن هذا الإجراء.`)) {
      runMutation(() => deleteAppointment(id), "تم حذف الموعد.");
    }
  } else if (action === "toggle-schedule-subject") {
    const content = button.closest(".schedule-subject")?.querySelector(".schedule-subject-content");
    if (content) {
      const expanded = content.hidden;
      content.hidden = !expanded;
      button.setAttribute("aria-expanded", String(expanded));
      button.closest(".schedule-subject")?.classList.toggle("is-expanded", expanded);
    }
  }
  else if (action === "edit-subject") {
    const subject = getRecord("subject", id);
    if (subject) openRecordDialog("subject", subject);
  } else if (action === "add-lecture") {
    openRecordDialog("lecture", { type, source }, subjectId, type);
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

async function buildAIContext(question) {
  let documentContents = [];
  let documentNotice = "";
  try {
    documentContents = await getRelevantLectureDocuments(question, state);
  } catch (error) {
    documentNotice = error.message || "تعذّر استخراج محتوى الملف المرفق.";
  }
  return buildRelevantAIContext({
    question,
    state,
    conversation: getConversationContext(chatHistory.slice(0, -1)),
    documentContents,
    documentNotice
  });
}

function renderChatMessages() { const box = document.querySelector("#chat-messages"); if (!box) return; const welcome = box.querySelector(".chat-message-assistant"); const welcomeHTML = welcome ? welcome.outerHTML : ""; const items = chatHistory.map((item) => `<article class="chat-message ${item.role === "user" ? "chat-message-user" : "chat-message-assistant"}">${item.role === "assistant" ? timoAvatarMarkup() : ""}<div class="chat-bubble"><span class="chat-speaker">${item.role === "user" ? "أنت" : "المساعد الذكي"}</span><p>${escapeHTML(item.text)}</p></div></article>`).join(""); box.innerHTML = welcomeHTML + items; box.scrollTop = box.scrollHeight; }
function appendChatMessage(role, message) { appendChatHistory(chatHistory, role, message); renderChatMessages(); }
function renderAICommandResult(title, message, isError = false) { appendChatMessage("assistant", isError ? title + ": " + message : message); }

async function executeAIAction(action) {
  if (!action || typeof action !== "object" || typeof action.name !== "string" || !action.args || typeof action.args !== "object") {
    throw new Error("وصل أمر غير صالح من المساعد.");
  }
  if (action.name === "batch") {
    const actions = action.args.actions;
    const allowed = new Set(["set_lecture_status", "set_subject_grade", "delete_subject", "add_exam", "add_lecture", "delete_lecture", "update_exam", "delete_exam"]);
    if (!Array.isArray(actions) || actions.length < 2 || actions.length > 5
      || actions.some((item) => !item || !allowed.has(item.name) || !item.args || typeof item.args !== "object")) {
      throw new Error("مجموعة العمليات غير صالحة. يمكن تنفيذ عمليتين إلى خمس عمليات معروفة فقط.");
    }
    const preview = actions.map((item, index) => (index + 1) + ". " + item.name).join("\n");
    if (!confirm("تأكيد تنفيذ العمليات التالية بالترتيب؟\n\n" + preview + "\n\nقد تبقى العمليات السابقة محفوظة إذا فشلت عملية لاحقة.")) {
      appendAIActivity("batch", "cancelled", "رفض المستخدم تنفيذ مجموعة العمليات.");
      refreshTimoActivityPanel();
      return false;
    }
    let completed = 0;
    for (const item of actions) {
      try {
        const result = await executeAIActionSingle(item, { confirmed: true });
        if (result === false) {
          appendAIActivity(item.name, "failed", "لم تكتمل العملية ضمن المجموعة.");
          break;
        }
        completed += 1;
        appendAIActivity(item.name, "completed", "تم تنفيذ العملية ضمن مجموعة.");
      } catch (error) {
        appendAIActivity(item.name, "failed", error.message || "فشلت العملية.");
        break;
      }
    }
    const status = completed === actions.length ? "completed" : completed ? "partial" : "failed";
    appendAIActivity("batch", status, "اكتمل " + completed + " من " + actions.length + " عمليات.");
    refreshTimoActivityPanel();
    if (completed !== actions.length) showNotice("توقفت مجموعة العمليات بعد تنفيذ " + completed + " من " + actions.length + ". راجع سجل نشاط تيمو.", true);
    return completed === actions.length;
  }
  try {
    const result = await executeAIActionSingle(action);
    appendAIActivity(action.name, result === false ? "cancelled" : "completed", result === false ? "لم يتم إكمال العملية." : "تم تنفيذ العملية.");
    refreshTimoActivityPanel();
    return result;
  } catch (error) {
    appendAIActivity(action.name, "failed", error.message || "فشلت العملية.");
    refreshTimoActivityPanel();
    throw error;
  }
}

async function executeAIActionSingle(action, options = {}) {
  if (!action || typeof action !== "object" || typeof action.name !== "string" || !action.args || typeof action.args !== "object") {
    throw new Error("وصل أمر غير صالح من المساعد.");
  }

  const args = action.args;
  if (action.name === "set_lecture_status") {
    const lecture = getRecord("lecture", args.lectureId);
    if (!lecture) throw new Error("لم أجد المحاضرة المطلوبة.");
    if (!["notStarted", "needsReview", "mastered"].includes(args.status)) throw new Error("حالة المحاضرة المطلوبة غير صالحة.");
    const label = LECTURE_STATUSES.find((item) => item.id === args.status)?.label || args.status;
    return runMutation(
      () => updateLecture({ ...lecture, status: args.status, updatedAt: new Date().toISOString() }),
      `تم تحديث «${lecture.title}» إلى «${label}».`
    );
  }

  if (action.name === "set_subject_grade") {
    const subject = getSubject(args.subjectId);
    if (!subject) throw new Error("لم أجد المادة المطلوبة.");
    if (!["theoryGrade", "practicalGrade"].includes(args.gradeType)) throw new Error("نوع الدرجة غير صالح.");
    const grade = args.value === null || args.value === "" ? null : Number(args.value);
    if (grade !== null && (!Number.isFinite(grade) || grade < 0)) throw new Error("يجب أن تكون الدرجة رقماً يساوي صفراً أو أكثر.");
    const updated = { ...subject, updatedAt: new Date().toISOString() };
    if (grade === null) delete updated[args.gradeType];
    else updated[args.gradeType] = grade;
    const label = args.gradeType === "theoryGrade" ? "النظرية" : "العملية";
    return runMutation(() => updateSubject(updated), `تم حفظ الدرجة ${label} لمادة «${subject.name}».`);
  }

  if (action.name === "delete_subject") {
    const subject = getSubject(args.subjectId);
    if (!subject) throw new Error("لم أجد المادة المطلوبة.");
    const lectures = getSubjectLectures(subject.id, state.lectures).length;
    const exams = state.appointments.filter((item) => item.subjectId === subject.id).length;
    const grades = state.grades.filter((item) => item.subjectId === subject.id).length;
    const courseFiles = state.subjectCourseAttachments.filter((item) => item.subjectId === subject.id).length;
    const confirmed = options.confirmed === true || confirm(
      `تأكيد حذف المادة «${subject.name}»؟\n\nسيتم حذف ${lectures} محاضرة، و${exams} موعد/امتحان، و${grades} تقييماً، و${courseFiles} ملف دورة، إضافةً إلى مرفقات المحاضرات وبيانات المادة.\n\nلا يمكن التراجع عن هذا الإجراء.`
    );
    if (!confirmed) {
      renderAICommandResult("تم إلغاء الحذف", "لم يتم إجراء أي تغيير.");
      return false;
    }
    return runMutation(() => deleteSubject(subject.id), `تم حذف مادة «${subject.name}» وجميع سجلاتها وملفاتها المرتبطة.`, "");
  }

  if (action.name === "add_exam") {
    const subject = getSubject(args.subjectId);
    if (!subject) throw new Error("لم أجد المادة المرتبطة بالامتحان.");
    if (!["theoryExam", "practicalExam"].includes(args.kind)) throw new Error("نوع الامتحان غير صالح.");
    if (typeof args.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args.date) || Number.isNaN(Date.parse(`${args.date}T00:00:00`)) || new Date(`${args.date}T00:00:00`).toISOString().slice(0, 10) !== args.date) throw new Error("تاريخ الامتحان غير صالح أو غير محدد.");
    if (args.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(args.time)) throw new Error("وقت الامتحان غير صالح.");
    if (state.appointments.some((item) => item.subjectId === subject.id && appointmentType(item) === args.kind && item.date)) {
      throw new Error("يوجد امتحان مسجل من النوع نفسه لهذه المادة. عدّله من الجدول بدلاً من إضافة نسخة مكررة.");
    }
    const emptyTemplate = state.appointments.find((item) => item.subjectId === subject.id && appointmentType(item) === args.kind && !item.date);
    const record = {
      ...(emptyTemplate || {}),
      id: emptyTemplate?.id || makeId(),
      kind: args.kind,
      subjectId: subject.id,
      title: args.kind === "theoryExam" ? "الامتحان النظري" : "الامتحان العملي",
      date: args.date,
      time: typeof args.time === "string" ? args.time : "",
      location: typeof args.location === "string" ? args.location.slice(0, 120) : "",
      details: typeof args.details === "string" ? args.details.slice(0, 500) : "",
      createdAt: emptyTemplate?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const save = emptyTemplate ? updateAppointment : addAppointment;
    return runMutation(() => save(record), `تمت إضافة موعد ${record.title} لمادة «${subject.name}».`);
  }

  if (action.name === "add_lecture") {
    const subject = getSubject(args.subjectId);
    const title = typeof args.title === "string" ? args.title.trim() : "";
    if (!subject) throw new Error("لم أجد المادة المطلوبة لإضافة المحاضرة.");
    if (!title || title.length > 120) throw new Error("عنوان المحاضرة مطلوب وبحد أقصى 120 حرفاً.");
    if (!["theory", "practical"].includes(args.type)) throw new Error("نوع المحاضرة غير صالح.");
    if (!["doctor", "library"].includes(args.source || "doctor")) throw new Error("مصدر المحاضرة غير صالح.");
    if (!["notStarted", "needsReview", "mastered"].includes(args.status || "notStarted")) throw new Error("حالة المحاضرة غير صالحة.");
    if (state.lectures.some((item) => item.subjectId === subject.id && item.title.trim() === title)) throw new Error("توجد محاضرة بالعنوان نفسه ضمن هذه المادة.");
    const now = new Date().toISOString();
    const record = { id: makeId(), subjectId: subject.id, title, type: args.type, source: args.source || "doctor", status: args.status || "notStarted", description: "", createdAt: now, updatedAt: now };
    return runMutation(() => addLecture(record), "تمت إضافة «" + title + "» إلى مادة «" + subject.name + "».");
  }

  if (action.name === "delete_lecture") {
    const lecture = getRecord("lecture", args.lectureId);
    if (!lecture) throw new Error("لم أجد المحاضرة المطلوبة.");
    if (options.confirmed !== true && !confirm("حذف المحاضرة «" + lecture.title + "»؟ سيتم حذف مرفقها والنص المستخرج المرتبط بها أيضاً.")) {
      renderAICommandResult("تم إلغاء الحذف", "لم يتم إجراء أي تغيير.");
      return false;
    }
    return runMutation(() => deleteLecture(lecture.id), "تم حذف المحاضرة «" + lecture.title + "» وملفاتها المرتبطة.");
  }

  if (action.name === "update_exam") {
    const appointment = getRecord("appointment", args.appointmentId);
    if (!appointment || appointmentType(appointment) === "personal") throw new Error("لم أجد الامتحان المطلوب.");
    const date = typeof args.date === "string" ? args.date : appointment.date;
    const time = typeof args.time === "string" ? args.time : appointment.time || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + "T00:00:00"))) throw new Error("تاريخ الامتحان غير صالح.");
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("وقت الامتحان غير صالح.");
    const updated = { ...appointment, date, time, location: typeof args.location === "string" ? args.location.slice(0, 120) : appointment.location || "", details: typeof args.details === "string" ? args.details.slice(0, 500) : appointment.details || "", updatedAt: new Date().toISOString() };
    return runMutation(() => updateAppointment(updated), "تم تحديث موعد " + appointmentTitle(updated) + ".");
  }

  if (action.name === "delete_exam") {
    const appointment = getRecord("appointment", args.appointmentId);
    if (!appointment || appointmentType(appointment) === "personal") throw new Error("لم أجد الامتحان المطلوب.");
    if (options.confirmed !== true && !confirm("حذف موعد " + appointmentTitle(appointment) + "؟")) {
      renderAICommandResult("تم إلغاء الحذف", "لم يتم إجراء أي تغيير.");
      return false;
    }
    return runMutation(() => deleteAppointment(appointment.id), "تم حذف موعد الامتحان.");
  }
  throw new Error("هذا النوع من العمليات غير مسموح به حالياً.");
}

async function handleAICommand(event) {
  event.preventDefault();
  const input = document.querySelector("#command-input");
  const submitButton = document.querySelector("#command-form button[type=submit]");
  const question = input?.value.trim() || "";
  if (!question || input?.disabled) return;
  appendChatMessage("user", question); input.value = ""; input.disabled = true; if (submitButton) submitButton.disabled = true;
  const pending = document.createElement("article"); pending.className = "chat-message chat-message-assistant chat-pending"; pending.innerHTML = `${timoAvatarMarkup()}<div class="chat-bubble"><span class="chat-speaker">المساعد الذكي</span><p>عم فكّر بالطلب...</p></div>`;
  document.querySelector("#chat-messages")?.append(pending);
  try { const context = await buildAIContext(question); const result = await askStudyFlowAI(question, context); pending.remove(); if (result.type === "answer") renderAICommandResult("المساعد الذكي", result.answer); else if (result.type === "clarification") renderAICommandResult("المساعد الذكي", result.question); else if (result.type === "action") { if (typeof result.message === "string" && result.message.trim()) renderAICommandResult("المساعد الذكي", result.message); await executeAIAction(result.action); } else throw new Error("نوع الاستجابة من المساعد غير معروف."); }
  catch (error) { pending.remove(); renderAICommandResult("المساعد الذكي", error.message || "حدث خطأ غير متوقع.", true); }
  finally { if (submitButton) submitButton.disabled = false; if (input) { input.disabled = false; input.focus(); } }
}

document.addEventListener("submit", (event) => { if (event.target?.id === "command-form") void handleAICommand(event); });

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    navigateTo("timo");
    renderApp();
    document.querySelector("#command-input")?.focus();
  }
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
    if (type === "appointment") {
      const data = new FormData(form);
      const eventType = String(data.get("eventType") || "personal");
      const subjectId = String(data.get("subjectId") || "");
      record = { id: oldRecord?.id || makeId(), kind: eventType, subjectId: subjectId || undefined, title: String(data.get("name") || "").trim(), date: String(data.get("date") || ""), time: String(data.get("time") || ""), location: String(data.get("location") || "").trim(), details: String(data.get("details") || "").trim() };
      if (!record.title && eventType !== "personal") record.title = eventType === "theoryExam" ? "الامتحان النظري" : "الامتحان العملي";
      if (!record.title) throw formError("هذا الحقل مطلوب. أدخل اسم الموعد.", "name");
      if (!record.date) throw formError("حدد تاريخ الحدث.", "date");
      if (eventType !== "personal" && !subjectId) throw formError("اختر المادة المرتبطة بالامتحان.", "subjectId");
      if (subjectId && !getSubject(subjectId)) throw formError("المادة المرتبطة غير موجودة.", "subjectId");
      if (eventType !== "personal") {
        const existingExam = state.appointments.find((item) => item.id !== record.id && item.subjectId === subjectId && appointmentType(item) === eventType && item.date);
        if (existingExam) throw formError("يوجد امتحان من النوع نفسه لهذه المادة.", "subjectId");
        const emptyTemplate = state.appointments.find((item) => item.id !== record.id && item.subjectId === subjectId && appointmentType(item) === eventType && !item.date);
        if (emptyTemplate) record.id = emptyTemplate.id;
      }
      if (record.title.length > 120 || record.details.length > 500) throw formError("تحقق من طول بيانات الموعد.", "name");
    } else {
      record = readFormRecord(new FormData(form), type, oldRecord);
    }
    if (type !== "subject" && type !== "appointment" && !getSubject(form.dataset.subjectId)) {
      throw formError("المادة المرتبطة غير موجودة.", "name");
    }
  } catch (error) {
    showValidationError(error);
    return;
  }

  const now = new Date().toISOString();
  let finalRecord = { ...oldRecord, ...record, createdAt: oldRecord?.createdAt || now, updatedAt: now };
  if (type !== "subject") finalRecord.subjectId = oldRecord?.subjectId || form.dataset.subjectId;
  if (type === "appointment") finalRecord = { ...record, createdAt: oldRecord?.createdAt || now, updatedAt: now };
  if (type === "lecture") finalRecord.source = record.source || oldRecord?.source || "doctor";
  if (type === "lecture" && !oldRecord) {
    finalRecord.title = record.title || defaultLectureTitle(finalRecord.subjectId, finalRecord.type, finalRecord.source);
    finalRecord.createdAt = nextLectureCreatedAt(finalRecord.subjectId);
  }
  if (type === "subject" && !oldRecord) {
    finalRecord.lectureSections = {
      "doctor-theory": true,
      "doctor-practical": false,
      "library-theory": false,
      "library-practical": false
    };
  }
  const attachmentFile = type === "lecture" ? form.elements.namedItem("attachment").files?.[0] : undefined;
  const removeAttachment = type === "lecture" && Boolean(form.elements.namedItem("removeAttachment")?.checked);
  const appointmentRecordExists = type === "appointment" && state.appointments.some((item) => item.id === finalRecord.id);
  const importPermissionRequest = type === "subject" && !oldRecord && state.importRootHandle
    ? requestImportWritePermission()
    : null;
  const operations = {
    subject: id ? () => updateSubject(finalRecord) : () => addSubject(finalRecord),
    lecture: id
      ? () => updateLecture(finalRecord, { file: attachmentFile, removeAttachment })
      : () => addLecture(finalRecord, attachmentFile),
    grade: id ? () => updateGrade(finalRecord) : () => addGrade(finalRecord),
    appointment: id || appointmentRecordExists ? () => updateAppointment(finalRecord) : () => addAppointment(finalRecord)
  };
  const submitButton = document.querySelector("#save-record");
  submitButton.disabled = true;
  form.querySelectorAll("[data-action=close-dialog]").forEach((control) => { control.disabled = true; });
  closeDialog();
  const successMessage = id ? "تم حفظ التعديلات." : "تمت إضافة السجل.";
  const saved = await runMutation(
    operations[type],
    successMessage,
    type === "subject" && !id ? `#subject=${encodeURIComponent(finalRecord.id)}` : undefined
  );
  if (saved && type === "subject" && !id && state.importRootHandle) {
    folderImportInProgress = true;
    try {
      const result = await syncImportDirectory(
        state.importRootHandle,
        state.subjects,
        state.lectures,
        importPermissionRequest
      );
      const retained = result.preservedHiddenSections?.length || 0;
      showNotice(retained
        ? `تمت إضافة المادة ومزامنة مجلداتها. أبقينا ${numberText(retained)} مجلداً مخفياً لاحتوائه على ملفات.`
        : "تمت إضافة المادة وتجهيز مجلد القسم النظري الظاهر.");
    } catch (error) {
      showNotice(`تمت إضافة المادة، لكن تعذّرت مزامنة مجلدها: ${error.message || "خطأ غير معروف"}`, true);
    } finally {
      folderImportInProgress = false;
    }
  }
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
  const backupInput = event.target.closest("[data-database-backup-file]");
  if (backupInput instanceof HTMLInputElement) {
    const file = backupInput.files?.[0];
    backupInput.value = "";
    if (file) restoreDatabaseBackupFromFile(file);
    return;
  }
  const sectionInput = event.target.closest("[data-action=toggle-lecture-section-enabled]");
  if (sectionInput instanceof HTMLInputElement) {
    const subject = getSubject(getCurrentSubjectId());
    const sectionId = sectionInput.dataset.sectionId;
    if (!subject || !LECTURE_SECTIONS.some((section) => section.id === sectionId) || mutationInProgress || folderImportInProgress) return;
    const settings = getSectionSettings(subject);
    const updatedSubject = {
      ...subject,
      lectureSections: { ...settings, [sectionId]: sectionInput.checked },
      updatedAt: new Date().toISOString()
    };
    const permissionRequest = requestImportWritePermission();
    void (async () => {
      const saved = await runMutation(
        () => updateSubject(updatedSubject),
        "تم تحديث أقسام المحاضرات."
      );
      if (!saved || !state.importRootHandle) return;
      folderImportInProgress = true;
      try {
        const syncResult = await syncImportDirectory(
          state.importRootHandle,
          state.subjects,
          state.lectures,
          permissionRequest
        );
        const retained = syncResult.preservedHiddenSections?.length || 0;
        showNotice(retained
          ? `تمت مزامنة المجلدات. أبقينا ${numberText(retained)} مجلداً مخفياً لأنه يحتوي ملفات؛ لن نحذف ملفات المصدر.`
          : "تم تحديث مجلدات الأقسام الظاهرة بنجاح.");
      } catch (error) {
        showNotice(`تم حفظ إعدادات الأقسام، لكن تعذّرت مزامنة المجلدات: ${error.message || "خطأ غير معروف"}`, true);
      } finally {
        folderImportInProgress = false;
      }
    })();
    return;
  }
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
  const files = [...(input.files || [])];
  if (!files.length) return;
  const subjectId = input.dataset.subjectCourseFile;
  input.value = "";
  runMutation(
    () => setSubjectCourseAttachments(subjectId, files),
    `تم حفظ ${numberText(files.length)} من ملفات الدورات.`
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
