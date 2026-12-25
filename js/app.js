import {
  addGrade,
  addLecture,
  addAppointment,
  addSubject,
  deleteGrade,
  deleteLecture,
  deleteLecturesForSection,
  deleteSubjectCourseFile,
  deleteAppointment,
  deleteSubject,
  getGrades,
  getLectureAttachment,
  getSecondaryLectureAttachments,
  getSecondaryLectureAttachmentCounts,
  getSecondaryLectureAttachment,
  addSecondaryLectureAttachments,
  renameSecondaryLectureAttachment,
  deleteSecondaryLectureAttachment,
  clearLectureContents,
  getLectureAttachments,
  getLectures,
  getAppointments,
  getLegacyRecords,
  getSetting,
  deleteSetting,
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
import { getStorageReport, formatBytes } from "./storage-manager.js";
import { STUDYFLOW_SYNC_CONFIG, isStudyFlowSyncConfigured } from "./sync/config.js";
import {
  getStudyFlowSupabaseClient, getStudyFlowSession, onStudyFlowAuthStateChange,
  signInWithGoogle, signOutStudyFlow
} from "./sync/auth.js";
import { getSyncConflicts, resolveSyncConflict, runSyncCycle } from "./sync/engine.js";
import { getSyncJournalMeta } from "./sync/journal.js";

try {
  localStorage.removeItem("studyFlowTimoChat");
  localStorage.removeItem("studyFlowTimoActivity");
} catch { /* Local storage may be unavailable in restricted browser contexts. */ }

const state = {
  subjects: [],
  lectures: [],
  grades: [],
  appointments: [],
  attachments: [],
  secondaryAttachments: [],
  secondaryAttachmentCounts: {},
  subjectCourseAttachments: [],
  legacyRecords: [],
  importDirectoryName: "",
  importRootHandle: null,
  importSupported: false,
  importReport: null,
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
let syncClient = null;
let syncSession = null;
let syncUnsubscribe = null;
let syncBusy = false;
let syncQueued = false;
let syncDebounceTimer = null;
let syncPollTimer = null;
let remoteRefreshInProgress = false;
let syncStatusMessage = "المزامنة غير مفعّلة حالياً";
let syncLastError = "";
let syncConflicts = [];
let syncBackupRequired = false;
let syncAccountMismatch = false;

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
  const progressBars = [
    { type: "theory", label: "نظري", total: progress.theory, mastered: progress.theoryMastered, percent: progress.theoryPercent },
    { type: "practical", label: "عملي", total: progress.practical, mastered: progress.practicalMastered, percent: progress.practicalPercent }
  ].filter((item) => item.total > 0).map((item) => `<div class="subject-progress-item">
      <div class="subject-progress-line"><span>${item.label}</span><strong>${percentText(item.percent)}</strong></div>
      <progress class="progress progress-${item.type}" value="${item.percent}" max="100" aria-label="${item.label}: أتقنت ${numberText(item.mastered)} من ${numberText(item.total)} محاضرة">${item.percent}%</progress>
    </div>`).join("");
  return `<article class="subject-card ${isComplete ? "is-complete" : ""}">
    <a class="subject-card-main" href="#subject=${encodeURIComponent(subject.id)}" data-subject-route="${escapeHTML(subject.id)}">
    <span class="subject-card-number" aria-label="رقم المادة">${numberText(index + 1)}</span><span class="subject-card-icon" aria-hidden="true">${iconBook()}</span><span class="subject-card-arrow" aria-hidden="true">←</span>
    <span class="subject-card-content"><strong class="subject-name">${escapeHTML(subject.name)}</strong>${subject.description || subject.code ? `<span class="subject-description">${escapeHTML(subject.description || subject.code)}</span>` : ""}</span>
    </a>${progressBars ? `<div class="subject-progress-list" aria-label="تقدم دراسة المادة">${progressBars}</div>` : ""}
  </article>`;
}

function formatAppointmentDate(date) {
  if (!date) return "لم يُحدد التاريخ";
  const [year, month, day] = date.split("-").map(Number);
  return Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)
    ? new Intl.DateTimeFormat("ar", { day: "numeric", month: "numeric", year: "numeric" }).format(new Date(year, month - 1, day))
    : "تاريخ غير صالح";
}

function formatAppointmentWeekday(date) {
  if (!date) return "يوم غير محدد";
  const [year, month, day] = date.split("-").map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return "تاريخ غير صالح";
  return new Intl.DateTimeFormat("ar", { weekday: "long" }).format(new Date(year, month - 1, day));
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
      : appointment.examOutcome === "failed" ? " exam-outcome-failed"
      : appointment.examOutcome === "uncertain" ? " exam-outcome-uncertain" : "";
    const outcomeLabel = appointment.examOutcome === "submitted"
      ? "قدّمتها"
      : appointment.examOutcome === "failed" ? "رسبت"
      : appointment.examOutcome === "uncertain" ? "غير مؤكدة" : "";
    return `<li class="appointment-row ${rowClass} exam-appointment-row appointment-${type}${past ? " is-past" : ""}${outcomeClass}">
      <div class="appointment-row-main exam-row-columns">
        <strong class="exam-subject-name"><span class="exam-subject-label">${escapeHTML(subject.name)}</span>${outcomeLabel ? `<span class="exam-outcome-tag">${outcomeLabel}</span>` : ""}</strong>
        <div class="exam-date-column">
          <span class="exam-weekday"><span class="exam-weekday-icon" aria-hidden="true">☀</span>${formatAppointmentWeekday(appointment.date)}</span>
          <span class="appointment-date"><span class="exam-date-icon">${iconCalendar()}</span>${formatAppointmentDate(appointment.date)}</span>
          <span class="appointment-time"><span class="exam-time-icon" aria-hidden="true">◷</span>${formatAppointmentTime(appointment.time) || "لم يُحدد الوقت"}</span>
        </div>
        ${renderExamCardStatus(appointment)}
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
  const days = getAppointmentCountdownDays(date);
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
  const upcomingExams = exams.filter((item) => isUpcomingDate(item.date) && !item.examOutcome);
  const examList = (type) => {
    const list = sortAppointments(exams.filter((item) => appointmentType(item) === type && !item.examOutcome));
    if (!list.length) return `<div class="exam-empty"><span class="exam-empty-icon" aria-hidden="true">${type === "theoryExam" ? iconBook() : iconLecture("practical")}</span><strong>لا توجد امتحانات مجدولة</strong></div>`;
    return `<ul class="appointment-list">${list.map((item, index) => {
      const subject = getSubject(item.subjectId);
      const next = list[index + 1];
      const gap = next ? Math.max(0, dateDifference(item.date, next.date) - 1) : null;
      return `${renderAppointmentRow(item, subject, true, "exam-list-item")}${gap === null ? "" : `<div class="exam-gap" aria-label="${gap === 0 ? "لا يوجد يوم فاصل" : `${numberText(gap)} ${gap === 1 ? "يوم فاصل" : "أيام فاصلة"}`} "><span class="exam-gap-content"><strong>${numberText(gap)}</strong><span>${gap === 0 ? "لا يوجد يوم فاصل" : gap === 1 ? "يوم فاصل" : "أيام فاصلة"}</span></span></div>`}`;
    }).join("")}</ul>`;
  };
  const recordedExams = sortAppointments(exams.filter((item) => item.examOutcome));
  const recordedSection = recordedExams.length
    ? `<section class="exam-recorded-group" aria-label="الامتحانات التي تم تسجيل حالتها"><ul class="appointment-list">${recordedExams.map((item) => {
      const subject = getSubject(item.subjectId);
      return renderAppointmentRow(item, subject, true, "exam-list-item");
    }).join("")}</ul></section>`
    : "";
  const orderedExams = sortAppointments(upcomingExams);
  const nearest = orderedExams[0];
  const nextTheory = orderedExams.find((item) => appointmentType(item) === "theoryExam");
  const nextPractical = orderedExams.find((item) => appointmentType(item) === "practicalExam");
  return `<section class="page-view schedules-view" aria-labelledby="schedule-title"><a class="back-link" href="#dashboard" data-route="dashboard"><span aria-hidden="true">←</span> العودة إلى رحلتي الدراسية</a><header class="page-heading"><div><h1 id="schedule-title">${selectedSubject ? `جدول ${escapeHTML(selectedSubject.name)}` : "جدول الامتحانات"}</h1></div><button class="button button-primary" type="button" data-action="add-appointment" data-subject-id="${selectedSubject?.id || ""}">+ إضافة امتحان</button></header><section class="exam-summary-grid">${renderExamSummaryCard("أقرب امتحان قادم", nearest, "◆", "summary-next")}${renderExamSummaryCard("أقرب امتحان نظري", nextTheory, "▣", "summary-theory")}${renderExamSummaryCard("أقرب امتحان عملي", nextPractical, "⚒", "summary-practical")}</section><div class="exam-columns"><section class="exam-group"><h2><span aria-hidden="true">▣</span> الامتحانات النظرية</h2>${examList("theoryExam")}</section><section class="exam-group"><h2><span aria-hidden="true">⚒</span> الامتحانات العملية</h2>${examList("practicalExam")}</section></div>${recordedSection}</section>`;
}
function getAppointmentCountdownDays(date, today = new Date().toISOString().slice(0, 10)) {
  return dateDifference(today, date);
}

function renderExamCardStatus(appointment) {
  return getAppointmentCountdownDays(appointment.date) <= 0 ? renderExamOutcomePicker(appointment) : renderAppointmentCountdown(appointment.date);
}
function renderExamOutcomePicker(appointment) {
  const choices = [
    { value: "submitted", symbol: "✓", label: "قدّمت الامتحان" },
    { value: "failed", symbol: "✕", label: "رسبت بالامتحان" },
    { value: "uncertain", symbol: "?", label: "حالة غير مؤكدة" }
  ];
  return `<div class="exam-outcome-picker" role="group" aria-label="حالة ${appointmentKind(appointment)}">
    ${choices.map((choice) => `<button class="exam-outcome-option outcome-${choice.value} ${appointment.examOutcome === choice.value ? "is-selected" : ""}" type="button" data-action="set-exam-outcome" data-id="${escapeHTML(appointment.id)}" data-status="${choice.value}" aria-label="${choice.label}" aria-pressed="${appointment.examOutcome === choice.value}" title="${choice.label}">
      <span class="exam-outcome-symbol" aria-hidden="true">${choice.symbol}</span>
    </button>`).join("")}
  </div>`;
}


function renderExamCountdown(subjectId) {
  const today = new Date().toISOString().slice(0, 10);
  const exams = state.appointments.filter((item) => item.subjectId === subjectId && appointmentType(item) !== "personal" && item.date);
  const byType = ["theoryExam", "practicalExam"].map((type) => {
    const typeExams = sortAppointments(exams.filter((item) =>
      appointmentType(item) === type && getAppointmentCountdownDays(item.date, today) > 0
    ));
    return typeExams[0] || null;
  }).filter(Boolean);
  if (!byType.length) return "";
  const badges = byType.map((item) => {
    const days = getAppointmentCountdownDays(item.date, today);
    const typeClass = `countdown-${appointmentType(item)}`;
    const unit = days === 1 ? "يوم متبقٍ" : "أيام متبقية";
    return `<a class="exam-countdown-badge ${typeClass}" href="#schedule=${encodeURIComponent(subjectId)}" aria-label="فتح امتحانات المادة: ${appointmentKind(item)}، متبقي ${numberText(days)} ${unit}"><span class="exam-countdown-label">${appointmentKind(item)}</span><strong class="exam-countdown-number">${numberText(days)}</strong><span class="exam-countdown-unit">${unit}</span></a>`;
  }).join("");
  return `<aside class="exam-countdown" aria-label="العد التنازلي للامتحانات القادمة">${badges}</aside>`;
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

function renderSyncTools() {
  const configured = isStudyFlowSyncConfigured();
  const status = !configured ? "المزامنة السحابية غير مفعّلة"
    : syncLastError ? "تعذّرت المزامنة"
    : syncAccountMismatch ? "هذا الجهاز مرتبط بحساب Google آخر"
    : syncBackupRequired ? "يلزم حفظ نسخة احتياطية قبل أول مزامنة"
    : syncSession ? syncStatusMessage : "لم يتم تسجيل الدخول";
  const account = syncSession?.user?.email || "لم يتم ربط حساب Google";
  const controls = !configured
    ? '<button class="button button-secondary" type="button" disabled>تسجيل الدخول عبر Google</button>'
    : syncSession
      ? syncAccountMismatch
        ? '<button class="button button-secondary" type="button" data-action="sync-logout">تسجيل الخروج</button>'
        : `${syncBackupRequired
            ? '<button class="button button-primary" type="button" data-action="sync-first-backup">تنزيل نسخة احتياطية وبدء المزامنة</button>'
            : '<button class="button button-primary" type="button" data-action="sync-now">مزامنة الآن</button>'}<button class="button button-secondary" type="button" data-action="sync-logout">تسجيل الخروج</button>`
      : '<button class="button button-primary" type="button" data-action="sync-google-login">المتابعة باستخدام Google</button>';

  return `<section class="settings-panel sync-settings-panel" aria-labelledby="sync-settings-title">
    <div class="settings-panel-heading">
      <div><h2 id="sync-settings-title">المزامنة بين الأجهزة</h2><p class="page-subtitle">احتفظ بموادك ومحاضراتك وملفاتك متزامنة بين اللابتوب والموبايل.</p></div>
      <span class="settings-status-icon" aria-hidden="true">☁</span>
    </div>
    <div class="sync-account-row">
      <div><strong id="sync-status">${escapeHTML(status)}</strong><small id="sync-account">${escapeHTML(account)}</small></div>
      <div class="sync-actions">${controls}</div>
    </div>
    <p class="sync-help" id="sync-help">${syncAccountMismatch
      ? "حمايةً لخصوصية بياناتك، لا يمكن مزامنة هذا الجهاز مع حساب مختلف عن الحساب الذي ارتبطت به بياناته سابقاً. سجّل الخروج واستخدم الحساب الأصلي."
      : syncBackupRequired
        ? "لحماية بيانات هذا الجهاز، يجب تنزيل نسخة احتياطية كاملة قبل أول رفع أو تنزيل من السحابة. لن تبدأ المزامنة قبل إتمام هذه الخطوة."
        : configured
        ? "تعمل المزامنة تلقائياً عند الاتصال بالإنترنت وبعد تسجيل الدخول."
        : "تم تجهيز أساس المزامنة، وسيبقى التخزين المحلي آمناً ومستقلاً حتى إكمال إعداد Supabase وGoogle OAuth في مرحلة التفعيل الأخيرة."}</p>
    <div class="sync-conflicts" id="sync-conflicts" aria-live="polite"></div>
  </section>`;
}

function updateSyncPanel() {
  const status = document.querySelector("#sync-status");
  const account = document.querySelector("#sync-account");
  const help = document.querySelector("#sync-help");
  if (status) status.textContent = syncLastError ? "تعذّرت المزامنة" : syncStatusMessage;
  if (account) account.textContent = syncSession?.user?.email || "لم يتم ربط حساب Google";
  if (help && syncLastError) help.textContent = syncLastError;
  const host = document.querySelector("#sync-conflicts");
  if (host) {
    host.innerHTML = syncConflicts.length
      ? '<h3>تعارضات تحتاج قرارك</h3>' + syncConflicts.map((item) => `<article class="sync-conflict-row">
          <div><strong>${escapeHTML(item.storeName)} / ${escapeHTML(item.recordId)}</strong><small>${escapeHTML(item.reason)}</small></div>
          <div class="sync-conflict-actions">
            <button type="button" class="button button-secondary" data-action="resolve-sync-conflict" data-store="${escapeHTML(item.storeName)}" data-id="${escapeHTML(item.recordId)}" data-choice="keep-local">اعتماد نسخة هذا الجهاز</button>
            <button type="button" class="button button-secondary" data-action="resolve-sync-conflict" data-store="${escapeHTML(item.storeName)}" data-id="${escapeHTML(item.recordId)}" data-choice="use-cloud">اعتماد النسخة السحابية</button>
          </div>
        </article>`).join("")
      : "";
  }
}

async function refreshSyncConflicts() {
  try {
    syncConflicts = await getSyncConflicts();
    updateSyncPanel();
  } catch (error) {
    syncLastError = error.message || "تعذّر تحميل تعارضات المزامنة.";
    updateSyncPanel();
  }
}

async function runAutomaticSync() {
  if (!isStudyFlowSyncConfigured() || !syncClient || !syncSession || syncBackupRequired || syncAccountMismatch) return;
  if (syncBusy) { syncQueued = true; return; }
  syncBusy = true;
  syncLastError = "";
  syncStatusMessage = "جارٍ مزامنة البيانات والملفات…";
  updateSyncPanel();
  try {
    const result = await runSyncCycle(syncClient, syncSession.user.id);
    await refreshSyncConflicts();
    const failedRecords = result.retried + result.pullErrors;
    if (failedRecords) {
      syncLastError = `تعذّرت مزامنة ${failedRecords} سجل أو ملف؛ ستتم إعادة المحاولة تلقائياً.`;
      syncStatusMessage = "بعض البيانات تحتاج إلى إعادة المحاولة";
    } else {
      syncStatusMessage = syncConflicts.length
        ? `اكتملت المزامنة مع ${syncConflicts.length} تعارض يحتاج مراجعة`
        : "تمت مزامنة بياناتك بنجاح";
    }
  } catch (error) {
    syncLastError = error.message || "حدث خطأ أثناء المزامنة.";
  } finally {
    syncBusy = false;
    updateSyncPanel();
    if (syncQueued) {
      syncQueued = false;
      window.setTimeout(() => void runAutomaticSync(), 250);
    }
  }
}

async function initializeCloudSync() {
  if (!isStudyFlowSyncConfigured()) return;
  try {
    syncLastError = "";
    syncClient = await getStudyFlowSupabaseClient(STUDYFLOW_SYNC_CONFIG);
    syncSession = await getStudyFlowSession(syncClient);
    const initialBinding = syncSession ? await getSyncJournalMeta("syncAccountBindingV1") : null;
    syncAccountMismatch = Boolean(initialBinding?.accountId && initialBinding.accountId !== syncSession.user.id);
    const initialBootstrap = syncSession && !syncAccountMismatch
      ? await getSyncJournalMeta("syncBootstrapV1") : null;
    syncBackupRequired = Boolean(syncSession && !syncAccountMismatch && (
      !initialBootstrap?.completedAt || initialBootstrap.accountId !== syncSession.user.id
    ));
    if (syncAccountMismatch) syncStatusMessage = "هذا الجهاز مرتبط بحساب Google آخر";
    else if (syncBackupRequired) syncStatusMessage = "بانتظار تنزيل النسخة الاحتياطية الأولى";
    renderApp();
    if (syncUnsubscribe) syncUnsubscribe();
    syncUnsubscribe = onStudyFlowAuthStateChange(syncClient, (_event, session) => {
      syncSession = session;
      syncLastError = "";
      if (syncPollTimer) window.clearInterval(syncPollTimer);
      syncPollTimer = null;
      if (session) {
        void (async () => {
          const binding = await getSyncJournalMeta("syncAccountBindingV1");
          syncAccountMismatch = Boolean(binding?.accountId && binding.accountId !== session.user.id);
          const bootstrap = !syncAccountMismatch
            ? await getSyncJournalMeta("syncBootstrapV1") : null;
          syncBackupRequired = !syncAccountMismatch
            && (!bootstrap?.completedAt || bootstrap.accountId !== session.user.id);
          if (syncAccountMismatch) {
            syncStatusMessage = "هذا الجهاز مرتبط بحساب Google آخر";
          } else if (syncBackupRequired) {
            syncStatusMessage = "بانتظار تنزيل النسخة الاحتياطية الأولى";
          } else {
            syncPollTimer = window.setInterval(() => void runAutomaticSync(), 60_000);
            await refreshSyncConflicts();
            await runAutomaticSync();
          }
          renderApp();
        })().catch((error) => {
          syncLastError = error.message || "تعذّر تهيئة جلسة المزامنة.";
          renderApp();
        });
      } else {
        syncBackupRequired = false;
        syncAccountMismatch = false;
        syncStatusMessage = "تم تسجيل الخروج؛ بياناتك المحلية لم تتغير";
        renderApp();
      }
    });
    if (syncSession && !syncBackupRequired) {
      if (syncPollTimer) window.clearInterval(syncPollTimer);
      syncPollTimer = window.setInterval(() => void runAutomaticSync(), 60_000);
      await refreshSyncConflicts();
      await runAutomaticSync();
    }
  } catch (error) {
    syncLastError = error.message || "تعذّر تهيئة المزامنة.";
    updateSyncPanel();
  }
}

function scheduleAutomaticSync() {
  if (!syncSession || syncBackupRequired || syncAccountMismatch || !isStudyFlowSyncConfigured()) return;
  window.clearTimeout(syncDebounceTimer);
  syncDebounceTimer = window.setTimeout(() => void runAutomaticSync(), 900);
}

function renderSettings() {
  return `<section class="page-view settings-view" id="settings" aria-labelledby="page-title">
    <header class="page-heading"><div><p class="eyebrow">إدارة StudyFlow</p><h1 id="page-title">الإعدادات</h1><p class="page-subtitle">إدارة مجلدات المحاضرات والنسخ الاحتياطية لبياناتك.</p></div><span class="heading-mark" aria-hidden="true">⚙</span></header>
    ${renderSyncTools()}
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
  const secondaryCount = state.secondaryAttachmentCounts[lecture.id] || 0;
  const source = lectureSource(lecture);
  return `<article class="lecture-card ${status.color} lecture-card-${source}-${lecture.type}" data-lecture-id="${escapeHTML(lecture.id)}">
    <div class="lecture-card-heading"><h3>${escapeHTML(lecture.title)}</h3>
      <div class="lecture-card-tools"><button class="icon-button secondary-files-button" type="button" data-action="manage-secondary-files" data-id="${escapeHTML(lecture.id)}" aria-label="الملفات الثانوية" title="الملفات الثانوية${secondaryCount ? ` (${secondaryCount})` : ""}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 12.5 14.5 6a4 4 0 0 1 5.7 5.7l-8.5 8.5a6 6 0 0 1-8.5-8.5l8.5-8.5"></path></svg>${secondaryCount ? `<span class="secondary-files-count">${numberText(secondaryCount)}</span>` : ""}</button>
      <details class="lecture-menu"><summary aria-label="خيارات المحاضرة ${escapeHTML(lecture.title)}"><span aria-hidden="true">⋮</span></summary>
        <div class="lecture-menu-items">
          ${attachment ? `<span class="lecture-menu-file-name" title="${escapeHTML(attachment.fileName)}">${escapeHTML(attachment.fileName)}</span><button type="button" data-action="open-lecture-file" data-id="${escapeHTML(lecture.id)}">فتح الملف</button><button type="button" data-action="download-lecture-file" data-id="${escapeHTML(lecture.id)}">تنزيل الملف</button>` : ""}
          <button type="button" data-action="edit-lecture" data-id="${escapeHTML(lecture.id)}">تعديل</button>
          <button class="danger-text" type="button" data-action="delete-lecture" data-id="${escapeHTML(lecture.id)}">حذف</button>
        </div>
      </details></div>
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
  return `<section class="lecture-section lecture-section-${section.id} section-accent-${section.color}" aria-labelledby="${section.id}-heading">
    <div class="section-heading compact-heading lecture-section-heading"><button class="lecture-section-toggle" type="button" data-action="toggle-lecture-section" data-section-id="${section.id}" data-subject-id="${escapeHTML(subjectId)}" aria-expanded="false"><span class="section-type-icon">${iconLecture(section.type)}</span><span class="lecture-section-copy"><h2 id="${section.id}-heading">${section.label}</h2><span class="section-description">${numberText(lectures.length)} محاضرات</span></span><span class="lecture-section-chevron" aria-hidden="true">⌄</span></button>
      <div class="lecture-section-actions">
        ${lectures.length ? `<button class="button button-small button-secondary danger-text" type="button" data-action="delete-section-lectures" data-section-id="${section.id}" data-subject-id="${escapeHTML(subjectId)}" aria-label="حذف جميع محاضرات قسم ${section.label}">حذف الكل</button>` : ""}
        <button class="button button-small button-secondary" type="button" data-action="add-lecture" data-type="${section.type}" data-source="${section.source}" data-subject-id="${escapeHTML(subjectId)}"><span class="button-plus" aria-hidden="true">+</span>إضافة محاضرة</button>
      </div></div>
    <div class="lecture-section-content" data-lazy-section="${section.id}" data-subject-id="${escapeHTML(subjectId)}" hidden></div>
  </section>`;
}

function renderLectureSectionContent(subjectId, sectionId) {
  const section = LECTURE_SECTIONS.find((item) => item.id === sectionId);
  if (!section) return "";
  const lectures = getSubjectLectures(subjectId, state.lectures)
    .filter((lecture) => lecture.type === section.type && lectureSource(lecture) === section.source);
  return lectures.length
    ? `<div class="lecture-grid">${lectures.map(renderLectureCard).join("")}</div>`
    : `<div class="category-empty"><p>لا توجد محاضرات في هذا القسم بعد.</p><button class="text-button" type="button" data-action="add-lecture" data-type="${section.type}" data-source="${section.source}" data-subject-id="${escapeHTML(subjectId)}">إضافة محاضرة</button></div>`;
}

function ensureLectureSectionRendered(content, subjectId, sectionId) {
  if (!content || content.dataset.loaded === "true") return;
  content.innerHTML = renderLectureSectionContent(subjectId, sectionId);
  content.dataset.loaded = "true";
}

function renderPdfExportType(subjectId, type) {
  const lectures = getSubjectLectures(subjectId, state.lectures).filter((lecture) => lecture.type === type);
  const label = type === "theory" ? "نظرية" : "عملية";
  const selectionOptions = lectures.map((lecture, index) => `<label class="pdf-lecture-choice"><input type="checkbox" data-export-lecture="${type}" value="${escapeHTML(lecture.id)}"><span>${numberText(index + 1)}</span><small>${escapeHTML(lecture.title || `محاضرة ${index + 1}`)}</small></label>`).join("");
  return `<div class="pdf-export-action">
    <button class="button button-secondary" type="button" data-action="toggle-export-selection" data-type="${type}" aria-expanded="false" aria-controls="export-selection-${type}">دمج المحاضرات ${label} PDF</button>
    <div class="pdf-export-selection" id="export-selection-${type}" hidden>
      <p class="pdf-export-hint">حدد المحاضرات التي تريد دمجها، حتى لو كانت متفرقة.</p>
      <div class="pdf-lecture-choices" role="group" aria-label="اختيار المحاضرات ${label}">
        ${selectionOptions || '<p>لا توجد محاضرات من هذا النوع.</p>'}
      </div>
      <div class="pdf-export-selection-actions">
        <button class="text-button" type="button" data-action="select-all-export-lectures" data-type="${type}" ${lectures.length ? "" : "disabled"}>تحديد الكل</button>
        <button class="text-button" type="button" data-action="clear-export-lectures" data-type="${type}" ${lectures.length ? "" : "disabled"}>إلغاء التحديد</button>
        <button class="button button-primary button-small" type="button" data-action="export-lecture-pdfs" data-type="${type}" data-subject-id="${escapeHTML(subjectId)}" ${lectures.length ? "" : "disabled"}>إنشاء الملف المدمج</button>
      </div>
    </div>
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
  const overviewStat = (label, completed, total, type, typeLabel) => {
    const percent = total ? Math.round((completed / total) * 100) : 0;
    const isComplete = total > 0 && completed === total;
    return `<article class="overview-stat overview-stat-${type} ${isComplete ? "is-complete" : ""}">
      <span>${label}</span>
      <strong>${numberText(completed)} / ${numberText(total)}</strong>
      <progress class="progress progress-mastered overview-stat-progress" value="${percent}" max="100" aria-label="${typeLabel}: ${numberText(completed)} من ${numberText(total)} محاضرة، النسبة ${percent}%">${percent}%</progress>
      <small>${percentText(percent)} متقن</small>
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
      ${overviewStat("إجمالي المحاضرات", progress.mastered, progress.total, "total", "إجمالي المحاضرات")}
      ${overviewStat("محاضرات نظرية", progress.theoryMastered, progress.theory, "theory", "محاضرات نظرية")}
      ${overviewStat("محاضرات عملية", progress.practicalMastered, progress.practical, "practical", "محاضرات عملية")}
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

function gradeCategoryLabel(category) {
  return ({ theory: "نظري", practical: "عملي", oral: "شفهي", coursework: "أعمال السنة", assignment: "وظائف" })[category] || "تقييم";
}

function gradePercent(grade) {
  return Number(grade.maxScore) > 0 ? Number(grade.score) / Number(grade.maxScore) * 100 : null;
}

function subjectGradeSummary(subjectId) {
  const records = state.grades.filter((grade) => grade.subjectId === subjectId && gradePercent(grade) !== null);
  if (!records.length) return null;
  const totalWeight = records.reduce((sum, grade) => sum + Math.max(0, Number(grade.weight) || 0), 0);
  const average = totalWeight > 0
    ? records.reduce((sum, grade) => sum + gradePercent(grade) * Math.max(0, Number(grade.weight) || 0), 0) / totalWeight
    : records.reduce((sum, grade) => sum + gradePercent(grade), 0) / records.length;
  return { records, average };
}

function renderGradeRecord(grade, subject) {
  const percent = gradePercent(grade);
  const passed = percent >= 50;
  return `<article class="grade-record">
    <div class="grade-record-main">
      <span class="grade-category-tag">${escapeHTML(gradeCategoryLabel(grade.category))}</span>
      <strong>${escapeHTML(grade.name || gradeCategoryLabel(grade.category))}</strong>
      <span class="grade-record-score ${passed ? "grade-pass" : "grade-fail"}">${numberText(grade.score)} <small>/ ${numberText(grade.maxScore)}</small></span>
      <span class="grade-record-percent">${numberText(percent.toFixed(1))}٪</span>
    </div>
    <div class="grade-record-actions">
      <button class="icon-button" type="button" data-action="edit-grade" data-id="${escapeHTML(grade.id)}" aria-label="تعديل ${escapeHTML(grade.name)}" title="تعديل">${iconEdit()}</button>
      <button class="icon-button danger-text" type="button" data-action="delete-grade" data-id="${escapeHTML(grade.id)}" aria-label="حذف ${escapeHTML(grade.name)}" title="حذف">${iconTrash()}</button>
    </div>
  </article>`;
}

function renderGradesPage() {
  const summaries = state.subjects.map((subject) => ({ subject, summary: subjectGradeSummary(subject.id) }));
  const recorded = summaries.filter((item) => item.summary);
  const allGrades = state.grades.filter((grade) => state.subjects.some((subject) => subject.id === grade.subjectId));
  const percentages = allGrades.map(gradePercent).filter(Number.isFinite);
  const totalWeight = allGrades.reduce((sum, grade) => sum + Math.max(0, Number(grade.weight) || 0), 0);
  const average = percentages.length
    ? totalWeight > 0
      ? allGrades.reduce((sum, grade) => sum + gradePercent(grade) * Math.max(0, Number(grade.weight) || 0), 0) / totalWeight
      : percentages.reduce((sum, value) => sum + value, 0) / percentages.length
    : null;
  const passedSubjects = recorded.filter((item) => item.summary.average >= 50).length;
  const successRate = recorded.length ? passedSubjects / recorded.length * 100 : null;
  const highest = percentages.length ? Math.max(...percentages) : null;
  const lowest = percentages.length ? Math.min(...percentages) : null;
  const stats = [
    ["المواد المسجّلة", numberText(recorded.length), "من " + numberText(state.subjects.length) + " مادة"],
    ["المعدل الحالي", average === null ? "—" : numberText(average.toFixed(1)) + "٪", "متوسط التقييمات بحسب أوزانها"],
    ["أعلى علامة", highest === null ? "—" : numberText(highest.toFixed(1)) + "٪", "من التقييمات المسجلة"],
    ["أقل علامة", lowest === null ? "—" : numberText(lowest.toFixed(1)) + "٪", "من التقييمات المسجلة"],
    ["نسبة النجاح", successRate === null ? "—" : numberText(successRate.toFixed(1)) + "٪", "المواد بمعدل 50٪ فأكثر"]
  ];
  const cards = summaries.map(({ subject, summary }) => {
    const records = state.grades.filter((grade) => grade.subjectId === subject.id);
    return `<article class="grades-subject-card">
      <header class="grades-subject-heading">
        <div><h2>${escapeHTML(subject.name)}</h2>${subject.code ? `<span>${escapeHTML(subject.code)}</span>` : ""}</div>
        <span class="grade-status ${summary ? "is-recorded" : "is-empty"}">${summary ? "تم تسجيل العلامات" : "لم تُسجّل العلامة بعد"}</span>
      </header>
      ${summary ? `<div class="grades-subject-average"><span>معدل المادة</span><strong class="${summary.average >= 50 ? "grade-pass" : "grade-fail"}">${numberText(summary.average.toFixed(1))}٪</strong></div>` : '<p class="grade-empty-hint">لم تتم إضافة أي تقييم لهذه المادة.</p>'}
      <div class="grade-record-list">${records.length ? records.map((grade) => renderGradeRecord(grade, subject)).join("") : ""}</div>
      <button class="button button-secondary button-small grade-add-button" type="button" data-action="add-grade" data-subject-id="${escapeHTML(subject.id)}"><span aria-hidden="true">+</span> إضافة تقييم</button>
    </article>`;
  }).join("");
  return `<section class="page-view grades-view" aria-labelledby="grades-page-title">
    <header class="page-heading"><div><p class="eyebrow">متابعة الأداء الأكاديمي</p><h1 id="grades-page-title">العلامات</h1><p class="page-subtitle">سجّل تقييماتك وتابع نتائجك في جميع المواد.</p></div></header>
    <section class="grades-stats-grid" aria-label="إحصائيات العلامات">${stats.map(([label, value, hint]) => `<article class="grades-stat-card"><span>${label}</span><strong>${value}</strong><small>${hint}</small></article>`).join("")}</section>
    <section class="grades-subjects" aria-label="علامات المواد">${cards || '<div class="empty-state"><h3>لا توجد مواد مسجلة</h3><p>أضف المواد أولاً من صفحة رحلتي الدراسية.</p></div>'}</section>
    ${renderPageFooter()}
  </section>`;
}

function renderApp() {
  const isSettings = location.hash === "#settings";
  const isGrades = location.hash === "#grades";
  const isSchedule = location.hash.startsWith("#schedule");
  const subject = isSettings || isGrades ? null : getSubject(getCurrentSubjectId());
  pageContent.innerHTML = isSettings ? renderSettings()
    : isGrades ? renderGradesPage()
    : isSchedule ? renderSchedules(subject?.id) : subject ? renderSubjectDetails(subject) : renderDashboard();
  updateNavigation(Boolean(subject) && !isSchedule, isSettings);
  updateSyncPanel();
  // PDF attachment inspection is deferred until the user starts a merge.
  if (location.hash === "#subjects") document.querySelector("#subjects-section")?.scrollIntoView();
}

async function loadData() {
  await openDatabase();
  await Promise.all([deleteSetting("telegramSyncToken"), deleteSetting("timoWelcomeDismissed")]);
  let [subjects, lectures, grades, appointments, legacyRecords, attachments, subjectCourseAttachments, importRoot] = await Promise.all([
    getSubjects(), getLectures(), getGrades(), getAppointments(), getLegacyRecords(),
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
  state.importDirectoryName = importRoot?.kind === "directory" ? importRoot.name : "";
  state.importRootHandle = importRoot?.kind === "directory" ? importRoot : null;
  state.importSupported = supportsFolderImport();
  state.attachments = attachments;
  state.secondaryAttachmentCounts = await getSecondaryLectureAttachmentCounts();
  state.secondaryAttachments = [];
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
    ensureLectureSectionRendered(content, toggle.dataset.subjectId || getCurrentSubjectId(), sectionId);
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

window.addEventListener("online", scheduleAutomaticSync);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") scheduleAutomaticSync();
});
window.addEventListener("studyflow:local-change", (event) => {
  const stores = event.detail?.storeNames || [];
  if (stores.length && stores.every((name) => name === "settings")) return;
  scheduleAutomaticSync();
});
window.addEventListener("studyflow:remote-change", async () => {
  if (remoteRefreshInProgress) return;
  remoteRefreshInProgress = true;
  try {
    await loadData();
    renderApp();
  } catch (error) {
    showNotice(error.message || "وصلت تغييرات من جهاز آخر وتعذّر تحديث العرض.", true);
  } finally {
    remoteRefreshInProgress = false;
  }
});

async function startApplication() {
  loadingState.hidden = false;
  errorState.hidden = true;
  appContent.hidden = true;
  try {
    await loadData();
    loadingState.hidden = true;
    appContent.hidden = false;
    renderApp();
    void initializeCloudSync();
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


function appointmentDatePicker(value = "") {
  const today = new Date();
  const [savedYear, savedMonth, savedDay] = String(value || "").split("-").map(Number);
  const year = savedYear || today.getFullYear();
  const month = savedMonth || today.getMonth() + 1;
  const day = savedDay || today.getDate();
  const firstYear = Math.min(today.getFullYear() - 2, year);
  const lastYear = Math.max(today.getFullYear() + 8, year);
  const yearOptions = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index);
  const monthNames = Array.from({ length: 12 }, (_, index) =>
    new Intl.DateTimeFormat("ar", { month: "long" }).format(new Date(2024, index, 1))
  );
  const daysInMonth = new Date(year, month, 0).getDate();
  const selectedDay = Math.min(day, daysInMonth);
  const options = (items, selected) => items.map(([optionValue, label]) =>
    `<option value="${optionValue}"${optionValue === selected ? " selected" : ""}>${label}</option>`
  ).join("");
  const dayItems = Array.from({ length: daysInMonth }, (_, index) => [index + 1, numberText(index + 1)]);
  const monthItems = monthNames.map((name, index) => [index + 1, `${name} (${index + 1})`]);
  const yearItems = yearOptions.map((item) => [item, String(item)]);
  const dateLabel = new Intl.DateTimeFormat("ar", { day: "numeric", month: "long", year: "numeric" })
    .format(new Date(year, month - 1, selectedDay));
  return `<div class="form-field appointment-date-field">
    <span>التاريخ</span>
    <input type="hidden" name="date" value="${year}-${String(month).padStart(2, "0")}-${String(selectedDay).padStart(2, "0")}">
    <button class="date-picker-trigger" type="button" data-action="open-date-picker" aria-haspopup="dialog" aria-expanded="false">
      <span class="date-picker-trigger-icon" aria-hidden="true">▦</span>
      <span data-date-label>${dateLabel}</span>
      <span class="date-picker-trigger-caret" aria-hidden="true">⌄</span>
    </button>
    <div class="date-picker-popover" data-date-popover hidden>
      <div class="date-picker-popover-heading"><strong>اختيار التاريخ</strong><span>اختر اليوم والشهر والسنة</span></div>
      <div class="date-wheel" role="group" aria-label="اختيار تاريخ الحدث">
        <label class="date-wheel-column"><span>اليوم</span><select size="5" data-date-part="day" aria-label="اليوم">${options(dayItems, selectedDay)}</select></label>
        <label class="date-wheel-column"><span>الشهر</span><select size="5" data-date-part="month" aria-label="الشهر">${options(monthItems, month)}</select></label>
        <label class="date-wheel-column"><span>السنة</span><select size="5" data-date-part="year" aria-label="السنة">${options(yearItems, year)}</select></label>
      </div>
      <div class="date-picker-popover-actions">
        <button type="button" class="button button-secondary" data-action="cancel-date-picker">إلغاء</button>
        <button type="button" class="button button-primary" data-action="confirm-date-picker">تأكيد التاريخ</button>
      </div>
    </div>
    <span class="field-error" data-error-for="date" hidden></span>
  </div>`;
}

function updateAppointmentDatePicker() {
  const daySelect = form.querySelector('[data-date-part="day"]');
  const monthSelect = form.querySelector('[data-date-part="month"]');
  const yearSelect = form.querySelector('[data-date-part="year"]');
  if (!daySelect || !monthSelect || !yearSelect) return;
  const year = Number(yearSelect.value);
  const month = Number(monthSelect.value);
  const day = Number(daySelect.value);
  const dayCount = new Date(year, month, 0).getDate();
  const selectedDay = Math.min(day, dayCount);
  if (daySelect.options.length !== dayCount) {
    daySelect.innerHTML = Array.from({ length: dayCount }, (_, index) =>
      `<option value="${index + 1}">${numberText(index + 1)}</option>`
    ).join("");
  }
  daySelect.value = String(selectedDay);
}

function setAppointmentDatePickerOpen(open) {
  const popover = form.querySelector("[data-date-popover]");
  const trigger = form.querySelector('[data-action="open-date-picker"]');
  if (!popover || !trigger) return;
  popover.hidden = !open;
  trigger.setAttribute("aria-expanded", String(open));
}

function confirmAppointmentDatePicker() {
  const day = Number(form.querySelector('[data-date-part="day"]')?.value);
  const month = Number(form.querySelector('[data-date-part="month"]')?.value);
  const year = Number(form.querySelector('[data-date-part="year"]')?.value);
  if (!day || !month || !year) return;
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  form.elements.namedItem("date").value = date;
  form.querySelector("[data-date-label]").textContent =
    new Intl.DateTimeFormat("ar", { day: "numeric", month: "long", year: "numeric" })
      .format(new Date(year, month - 1, day));
  setAppointmentDatePickerOpen(false);
  const error = form.querySelector('[data-error-for="date"]');
  if (error) { error.hidden = true; error.textContent = ""; }
}

function resetAppointmentDatePicker() {
  const value = form.elements.namedItem("date")?.value;
  if (!value) return;
  const [year, month, day] = value.split("-").map(Number);
  const yearSelect = form.querySelector('[data-date-part="year"]');
  const monthSelect = form.querySelector('[data-date-part="month"]');
  if (!yearSelect || !monthSelect) return;
  yearSelect.value = String(year);
  monthSelect.value = String(month);
  updateAppointmentDatePicker();
  const daySelect = form.querySelector('[data-date-part="day"]');
  if (daySelect) daySelect.value = String(day);
  setAppointmentDatePickerOpen(false);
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
    const eventType = isEdit ? appointmentType(record) : "theoryExam";
    const subjectChoices = [["", "حدث عام بدون مادة"], ...state.subjects.map((item) => [item.id, item.name])];
    fields = field("eventType", "نوع الحدث", eventType, { select: [["theoryExam", "امتحان نظري"], ["practicalExam", "امتحان عملي"], ["personal", "حدث شخصي"]] }) +
      field("subjectId", "المادة", isEdit ? record.subjectId : "", { select: subjectChoices }) +
      field("name", "عنوان الحدث", eventType === "personal" ? record.title : appointmentTitle(record), { required: eventType === "personal", maxLength: 120 }) +
      appointmentDatePicker(record.date) +
      field("time", "الوقت (اختياري)", record.time, { type: "time" }) +
      field("location", "المكان أو القاعة (اختياري)", record.location, { maxLength: 120 }) +
      field("details", "تفاصيل إضافية (اختياري)", record.details, { maxLength: 500, multiline: true });
  } else {
    fields = field("category", "نوع التقييم", record.category || "theory", { select: [["theory", "نظري"], ["practical", "عملي"], ["oral", "شفهي"], ["coursework", "أعمال السنة"], ["assignment", "وظائف"]] }) +
      field("name", "اسم التقييم", record.name, { required: true, maxLength: 100 }) +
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


let secondaryFilesDialog;
let secondaryFilesLectureId = "";
let voiceRecorder = null;
let voiceRecorderStream = null;
let voiceRecordingStartedAt = 0;
let voiceRecordingTimer = null;

function formatRecordingTime(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
}

async function saveVoiceNote(blob, mimeType) {
  const extension = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
  const file = new File([blob], "voice-note-" + new Date().toISOString().replace(/[:.]/g, "-") + "." + extension, {
    type: mimeType || "audio/webm",
    lastModified: Date.now()
  });
  await addSecondaryLectureAttachments(secondaryFilesLectureId, [file]);
  await loadData();
  state.secondaryAttachments = await getSecondaryLectureAttachments(secondaryFilesLectureId);
  renderSecondaryFilesDialog();
  renderApp();
  showNotice("تم حفظ التسجيل الصوتي ضمن مرفقات المحاضرة.");
}

async function startVoiceNoteRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showNotice("تسجيل الصوت غير مدعوم في هذا المتصفح. يمكنك رفع تسجيل صوتي جاهز بدلاً من ذلك.", true);
    return;
  }
  try {
    voiceRecorderStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const preferredType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported?.(type));
    voiceRecorder = new MediaRecorder(voiceRecorderStream, preferredType ? { mimeType: preferredType } : undefined);
    const chunks = [];
    voiceRecorder.addEventListener("dataavailable", (event) => {
      if (event.data?.size) chunks.push(event.data);
    });
    voiceRecorder.addEventListener("stop", async () => {
      const mimeType = voiceRecorder?.mimeType || chunks[0]?.type || "audio/webm";
      const blob = new Blob(chunks, { type: mimeType });
      voiceRecorderStream?.getTracks().forEach((track) => track.stop());
      voiceRecorderStream = null;
      voiceRecorder = null;
      clearInterval(voiceRecordingTimer);
      voiceRecordingTimer = null;
      try {
        if (blob.size) await saveVoiceNote(blob, mimeType);
        else showNotice("لم يتم التقاط صوت. حاول التسجيل مجدداً.", true);
      } catch (error) { showNotice(error.message || "تعذّر حفظ التسجيل الصوتي.", true); }
      if (secondaryFilesDialog?.open) renderSecondaryFilesDialog();
    });
    voiceRecorder.start();
    voiceRecordingStartedAt = Date.now();
    renderSecondaryFilesDialog();
    voiceRecordingTimer = setInterval(() => {
      const timer = secondaryFilesDialog?.querySelector("#voice-recording-time");
      if (timer) timer.textContent = formatRecordingTime(Date.now() - voiceRecordingStartedAt);
    }, 500);
  } catch (error) {
    voiceRecorderStream?.getTracks().forEach((track) => track.stop());
    voiceRecorderStream = null;
    showNotice(error.name === "NotAllowedError"
      ? "لم يتم السماح باستخدام الميكروفون. فعّل إذن الميكروفون للموقع ثم حاول مجدداً."
      : "تعذّر تشغيل الميكروفون. تأكد من توصيله ومنح المتصفح الإذن.", true);
  }
}

function stopVoiceNoteRecording() {
  if (voiceRecorder && voiceRecorder.state !== "inactive") voiceRecorder.stop();
}

function getSecondaryFilesDialog() {
  if (secondaryFilesDialog) return secondaryFilesDialog;
  secondaryFilesDialog = document.createElement("dialog");
  secondaryFilesDialog.className = "record-dialog secondary-files-dialog";
  secondaryFilesDialog.setAttribute("aria-labelledby", "secondary-files-title");
  document.body.append(secondaryFilesDialog);
  secondaryFilesDialog.addEventListener("click", (event) => {
    if (event.target === secondaryFilesDialog) secondaryFilesDialog.close();
  });
  secondaryFilesDialog.addEventListener("close", stopVoiceNoteRecording);
  secondaryFilesDialog.addEventListener("change", async (event) => {
    const picker = event.target;
    if (!["secondary-files-picker", "secondary-audio-picker"].includes(picker.id) || !picker.files?.length) return;
    const files = [...picker.files];
    picker.value = "";
    try {
      await addSecondaryLectureAttachments(secondaryFilesLectureId, files);
      await loadData();
      state.secondaryAttachments = await getSecondaryLectureAttachments(secondaryFilesLectureId);
      renderSecondaryFilesDialog();
      renderApp();
      showNotice("تمت إضافة " + numberText(files.length) + (picker.id === "secondary-audio-picker" ? " تسجيلات صوتية." : " ملفات ثانوية."));
    } catch (error) { showNotice(error.message || "تعذّرت إضافة الملفات الثانوية.", true); }
  });
  return secondaryFilesDialog;
}

function renderSecondaryFilesDialog() {
  if (!secondaryFilesDialog) return;
  const lecture = getRecord("lecture", secondaryFilesLectureId);
  if (!lecture) { secondaryFilesDialog.close(); return; }
  const files = state.secondaryAttachments.filter((item) => item.lectureId === secondaryFilesLectureId);
  const rows = files.map((file) => {
    const isAudio = String(file.mimeType || "").startsWith("audio/");
    const displayName = file.displayName || (isAudio ? "تسجيل صوتي" : "ملف ثانوي");
    return '<article class="secondary-file-row' + (isAudio ? ' secondary-file-audio' : '') + '"><div class="secondary-file-info"><strong>' + (isAudio ? '♫ ' : '') + escapeHTML(displayName) + '</strong><small>' + escapeHTML(file.fileName) + ' · ' + formatBytes(file.size || 0) + '</small></div><div class="secondary-file-actions"><button class="secondary-file-action" type="button" data-action="open-secondary-file" data-id="' + escapeHTML(file.id) + '">' + (isAudio ? "تشغيل" : "فتح") + '</button><button class="secondary-file-action" type="button" data-action="download-secondary-file" data-id="' + escapeHTML(file.id) + '">تنزيل</button><button class="secondary-file-action" type="button" data-action="rename-secondary-file" data-id="' + escapeHTML(file.id) + '">إعادة تسمية</button><button class="secondary-file-action secondary-file-action-danger" type="button" data-action="delete-secondary-file" data-id="' + escapeHTML(file.id) + '">حذف</button></div></article>';
  }).join("");
  const isRecording = Boolean(voiceRecorder && voiceRecorder.state === "recording");
  secondaryFilesDialog.innerHTML = '<div class="dialog-heading"><h2 id="secondary-files-title">الملفات الثانوية — ' + escapeHTML(lecture.title) + '</h2><button class="icon-button" type="button" data-action="close-secondary-files" aria-label="إغلاق">×</button></div><p class="section-description">أرفق ملفات مساعدة أو سجّل ملاحظة صوتية مرتبطة بهذه المحاضرة.</p><div class="secondary-files-list">' + (rows || '<div class="inline-empty">لا توجد ملفات ثانوية لهذه المحاضرة بعد.</div>') + '</div><section class="secondary-files-add-panel"><div class="secondary-files-add-heading"><strong>إضافة مرفق</strong><span>ملفات أو تسجيل صوتي</span></div><div class="secondary-files-add-actions"><button class="button button-primary" type="button" data-action="add-secondary-files">＋ إضافة ملف</button><button class="button button-secondary" type="button" data-action="add-secondary-audio">♫ رفع Voice Note</button><button class="button button-secondary" type="button" data-action="' + (isRecording ? "stop-voice-note" : "start-voice-note") + '">' + (isRecording ? "■ إيقاف التسجيل وحفظه" : "● تسجيل Voice Note") + '</button></div><div class="voice-recording-status' + (isRecording ? ' is-recording' : '') + '" ' + (isRecording ? '' : 'hidden') + '><span class="voice-recording-dot"></span><span>' + (isRecording ? "جارٍ التسجيل" : "") + '</span><strong id="voice-recording-time">' + (isRecording ? formatRecordingTime(Date.now() - voiceRecordingStartedAt) : "00:00") + '</strong></div><input id="secondary-files-picker" class="visually-hidden" type="file" multiple><input id="secondary-audio-picker" class="visually-hidden" type="file" accept="audio/*,.m4a,.mp3,.wav,.ogg,.webm,.aac" multiple></section><div class="dialog-actions"><button class="button button-secondary" type="button" data-action="close-secondary-files">إغلاق</button></div>';
}

async function openSecondaryFilesDialog(lectureId) {
  if (!getRecord("lecture", lectureId)) return;
  secondaryFilesLectureId = lectureId;
  state.secondaryAttachments = await getSecondaryLectureAttachments(lectureId);
  const element = getSecondaryFilesDialog();
  renderSecondaryFilesDialog();
  if (!element.open) element.showModal();
}

async function openSecondaryLectureFile(id) {
  await openStoredFile(() => getSecondaryLectureAttachment(id), "جارٍ فتح الملف الثانوي", "لم يتم العثور على الملف الثانوي.", "تعذّر فتح الملف الثانوي.");
}

async function downloadSecondaryLectureFile(id) {
  const file = await getSecondaryLectureAttachment(id);
  if (!file?.blob) { showNotice("لم يتم العثور على الملف الثانوي.", true); return; }
  const url = URL.createObjectURL(file.blob);
  openedFileUrls.add(url);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.fileName;
  anchor.click();
  setTimeout(() => { openedFileUrls.delete(url); URL.revokeObjectURL(url); }, 60000);
}

async function renameSecondaryFile(id) {
  const file = await getSecondaryLectureAttachment(id);
  if (!file) return;
  const name = prompt("الاسم المعروض للملف:", file.displayName || "ملف ثانوي");
  if (name === null) return;
  try {
    await renameSecondaryLectureAttachment(id, name);
    await loadData();
    state.secondaryAttachments = await getSecondaryLectureAttachments(secondaryFilesLectureId);
    renderSecondaryFilesDialog();
    renderApp();
    showNotice("تم تحديث اسم الملف.");
  } catch (error) { showNotice(error.message || "تعذّرت إعادة تسمية الملف.", true); }
}

async function deleteSecondaryFile(id) {
  const file = await getSecondaryLectureAttachment(id);
  if (!file || !confirm("حذف الملف «" + (file.displayName || file.fileName) + "»؟")) return;
  try {
    await deleteSecondaryLectureAttachment(id);
    await loadData();
    state.secondaryAttachments = await getSecondaryLectureAttachments(secondaryFilesLectureId);
    renderSecondaryFilesDialog();
    renderApp();
    showNotice("تم حذف الملف الثانوي.");
  } catch (error) { showNotice(error.message || "تعذّر حذف الملف الثانوي.", true); }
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
    return true;
  } catch (error) {
    showNotice(error.message || "تعذّر إنشاء النسخة الاحتياطية.", true);
    return false;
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

let pdfLibraryPromise;

function loadPdfLibrary() {
  if (globalThis.PDFLib?.PDFDocument) return Promise.resolve(globalThis.PDFLib);
  if (!pdfLibraryPromise) {
    pdfLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("./vendor/pdf-lib.min.js", import.meta.url).href;
      script.onload = () => globalThis.PDFLib?.PDFDocument
        ? resolve(globalThis.PDFLib)
        : reject(new Error("تعذّر تحميل مكتبة PDF."));
      script.onerror = () => {
        pdfLibraryPromise = null;
        reject(new Error("تعذّر تحميل مكتبة PDF. تحقق من الاتصال ثم حاول مجدداً."));
      };
      document.head.append(script);
    });
  }
  return pdfLibraryPromise;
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

  const allLectures = getSubjectLectures(subjectId, state.lectures).filter((lecture) => lecture.type === type);
  const selectedIds = new Set([...pageContent.querySelectorAll(`[data-export-lecture="${type}"]:checked`)].map((input) => input.value));
  const lectures = allLectures.filter((lecture) => selectedIds.has(lecture.id));
  if (!lectures.length) {
    status.textContent = "حدد محاضرة واحدة على الأقل قبل إنشاء الملف.";
    showNotice("لم تحدد أي محاضرة للدمج.", true);
    return;
  }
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
    const { PDFDocument } = await loadPdfLibrary();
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
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id, type, source, subjectId } = button.dataset;
  if (action === "edit-lecture" || action === "delete-lecture" || action === "open-lecture-file" || action === "download-lecture-file") {
    button.closest(".lecture-menu")?.removeAttribute("open");
  }
  if (action === "sync-first-backup") {
    const downloaded = await downloadDatabaseBackup();
    if (!downloaded) {
      syncBackupRequired = true;
      renderApp();
      return;
    }
    syncBackupRequired = false;
    syncStatusMessage = "تم تنزيل النسخة الاحتياطية؛ جارٍ بدء المزامنة الأولى…";
    renderApp();
    await runAutomaticSync();
  } else if (action === "sync-google-login") {
    try {
      if (!syncClient) syncClient = await getStudyFlowSupabaseClient(STUDYFLOW_SYNC_CONFIG);
      const redirectUrl = new URL(globalThis.location.href);
      redirectUrl.hash = "";
      redirectUrl.search = "";
      await signInWithGoogle(syncClient, redirectUrl.toString());
    } catch (error) {
      showNotice(error.message || "تعذّر بدء تسجيل الدخول عبر Google.", true);
    }
  } else if (action === "sync-now") {
    await runAutomaticSync();
    showNotice(syncLastError || "تم تحديث حالة المزامنة.");
  } else if (action === "sync-logout") {
    try {
      await signOutStudyFlow(syncClient);
      syncSession = null;
      syncBackupRequired = false;
      syncAccountMismatch = false;
      if (syncPollTimer) window.clearInterval(syncPollTimer);
      syncPollTimer = null;
      syncStatusMessage = "تم تسجيل الخروج؛ بياناتك المحلية لم تتغير";
      updateSyncPanel();
      renderApp();
    } catch (error) {
      showNotice(error.message || "تعذّر تسجيل الخروج.", true);
    }
  } else if (action === "resolve-sync-conflict") {
    try {
      await resolveSyncConflict(syncClient, syncSession.user.id, button.dataset.store, id, button.dataset.choice);
      await refreshSyncConflicts();
      await runAutomaticSync();
      showNotice("تم تطبيق قرار التعارض.");
    } catch (error) {
      showNotice(error.message || "تعذّر حل التعارض.", true);
    }
  } else if (action === "set-exam-outcome") {
    if (mutationInProgress) return;
    const appointment = getRecord("appointment", id);
    const selectedOutcome = button.dataset.status;
    const today = new Date().toISOString().slice(0, 10);
    if (!appointment || appointmentType(appointment) === "personal"
      || !["submitted", "failed", "uncertain"].includes(selectedOutcome) || appointment.date > today) {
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
      : outcome === "failed" ? "تم تسجيل حالة الرسوب."
      : outcome === "uncertain" ? "تم تسجيل الحالة كغير مؤكدة." : "تم إلغاء تحديد حالة الامتحان.";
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
  else if (action === "manage-secondary-files") void openSecondaryFilesDialog(id);
  else if (action === "close-secondary-files") secondaryFilesDialog?.close();
  else if (action === "add-secondary-files") document.querySelector("#secondary-files-picker")?.click();
  else if (action === "add-secondary-audio") document.querySelector("#secondary-audio-picker")?.click();
  else if (action === "start-voice-note") void startVoiceNoteRecording();
  else if (action === "stop-voice-note") stopVoiceNoteRecording();
  else if (action === "open-secondary-file") void openSecondaryLectureFile(id);
  else if (action === "download-secondary-file") void downloadSecondaryLectureFile(id);
  else if (action === "rename-secondary-file") void renameSecondaryFile(id);
  else if (action === "delete-secondary-file") void deleteSecondaryFile(id);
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
  else if (action === "toggle-export-selection") {
    const panel = button.parentElement?.querySelector(".pdf-export-selection");
    if (panel) {
      panel.hidden = !panel.hidden;
      button.setAttribute("aria-expanded", String(!panel.hidden));
    }
  }
  else if (action === "select-all-export-lectures" || action === "clear-export-lectures") {
    pageContent.querySelectorAll(`[data-export-lecture="${type}"]`).forEach((input) => { input.checked = action === "select-all-export-lectures"; });
  }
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
    if (!expanded) ensureLectureSectionRendered(content, button.dataset.subjectId || getCurrentSubjectId(), button.dataset.sectionId);
    content.hidden = expanded;
    button.setAttribute("aria-expanded", String(!expanded));
    button.closest(".lecture-section")?.classList.toggle("is-expanded", !expanded);
  }
  else if (action === "delete-section-lectures") {
    if (mutationInProgress) return;
    const section = LECTURE_SECTIONS.find((item) => item.id === button.dataset.sectionId);
    const targetSubjectId = button.dataset.subjectId || getCurrentSubjectId();
    if (!section || !getSubject(targetSubjectId)) return;
    const count = getSubjectLectures(targetSubjectId, state.lectures)
      .filter((lecture) => lecture.type === section.type && lectureSource(lecture) === section.source).length;
    if (!count) return;
    if (confirm(`حذف جميع محاضرات قسم «${section.label}» وعددها ${numberText(count)} من هذه المادة؟ سيتم حذف مرفقات هذه المحاضرات أيضاً، ولا يمكن التراجع عن ذلك.`)) {
      runMutation(
        () => deleteLecturesForSection({ subjectId: targetSubjectId, type: section.type, source: section.source }),
        `تم حذف ${numberText(count)} محاضرة من قسم «${section.label}».`
      );
    }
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
  if (event.target.matches("[data-date-part]")) updateAppointmentDatePicker();
});

form.addEventListener("click", (event) => {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "open-date-picker") {
    setAppointmentDatePickerOpen(true);
  } else if (action === "confirm-date-picker") {
    confirmAppointmentDatePicker();
  } else if (action === "cancel-date-picker") {
    resetAppointmentDatePicker();
  }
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
