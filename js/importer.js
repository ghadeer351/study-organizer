import { addLecture, getSetting, setSetting, updateLecture } from "./storage.js";

export const IMPORT_ROOT_SETTING_KEY = "studyFlowImportRootHandle";
const IMPORT_MAP_SETTING_KEY = "studyFlowImportFolderMap";
const IMPORT_INITIAL_RESET_SETTING_KEY = "studyFlowInboxInitialResetV1";
const FOLDER_SECTIONS = [
  { source: "doctor", sourceName: "الدكتور", type: "theory", typeName: "نظري" },
  { source: "doctor", sourceName: "الدكتور", type: "practical", typeName: "عملي" },
  { source: "library", sourceName: "المكتبات", type: "theory", typeName: "نظري" },
  { source: "library", sourceName: "المكتبات", type: "practical", typeName: "عملي" }
];

function emptyFolderMap() {
  return { version: 1, subjects: {}, lectures: {} };
}

function safeFolderName(value) {
  let name = String(value || "بدون اسم")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .trim()
    .replace(/[. ]+$/g, "")
    .replace(/\s+/g, " ");
  if (!name) name = "بدون اسم";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = `_${name}`;
  return name.slice(0, 90);
}

function chooseFolderName(savedName, label, id, usedNames) {
  if (savedName && !usedNames.has(savedName)) {
    usedNames.add(savedName);
    return savedName;
  }
  const base = safeFolderName(label);
  let candidate = base;
  if (usedNames.has(candidate)) candidate = `${base} (${String(id).slice(0, 6)})`;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${base} (${String(id).slice(0, 6)}-${suffix})`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

async function ensureDirectory(parent, name) {
  try {
    return { handle: await parent.getDirectoryHandle(name), created: false };
  } catch (error) {
    if (error?.name !== "NotFoundError") throw error;
    return { handle: await parent.getDirectoryHandle(name, { create: true }), created: true };
  }
}

async function ensureWritePermission(handle) {
  if (typeof handle?.requestPermission !== "function") {
    throw new Error("المتصفح لا يدعم صلاحيات الوصول المطلوبة للمجلد. استخدم Chrome أو Edge على الكمبيوتر.");
  }
  const permissionRequest = handle.requestPermission({ mode: "readwrite" });
  const permission = await permissionRequest;
  if (permission !== "granted") {
    throw new Error("لم يتم منح StudyFlow صلاحية الوصول إلى المجلد. اسمح بالوصول ثم أعد المحاولة.");
  }
}

function normalizeFolderMap(value) {
  if (!value || value.version !== 1 || !value.subjects || !value.lectures) return emptyFolderMap();
  return {
    version: 1,
    subjects: { ...value.subjects },
    lectures: { ...value.lectures }
  };
}

const DEFAULT_SECTION_SETTINGS = {
  "doctor-theory": true,
  "doctor-practical": false,
  "library-theory": false,
  "library-practical": false
};

function sectionIsEnabled(subject, section) {
  const settings = { ...DEFAULT_SECTION_SETTINGS, ...(subject.lectureSections || {}) };
  return settings[`${section.source}-${section.type}`] === true;
}

async function getExistingDirectory(parent, name) {
  try {
    return await parent.getDirectoryHandle(name);
  } catch (error) {
    if (error?.name === "NotFoundError") return null;
    throw error;
  }
}

async function removeEmptyDirectoryTree(parent, name) {
  const directory = await getExistingDirectory(parent, name);
  if (!directory) return true;

  for await (const entry of directory.values()) {
    if (entry.kind === "directory") {
      await removeEmptyDirectoryTree(directory, entry.name);
    }
  }

  for await (const entry of directory.values()) return false;
  if (typeof parent.removeEntry !== "function") return false;
  await parent.removeEntry(name);
  return true;
}

async function clearDirectoryContents(directory) {
  const entries = [];
  for await (const entry of directory.values()) entries.push(entry);
  for (const entry of entries) {
    if (entry.kind === "directory") {
      await clearDirectoryContents(await directory.getDirectoryHandle(entry.name));
    }
    await directory.removeEntry(entry.name);
  }
}

export async function isInboxInitialResetPending() {
  return (await getSetting(IMPORT_INITIAL_RESET_SETTING_KEY)) !== true;
}

async function resetInboxContentsOnce(root) {
  if (!(await isInboxInitialResetPending())) return false;
  await clearDirectoryContents(root);
  await setSetting(IMPORT_MAP_SETTING_KEY, emptyFolderMap());
  await setSetting(IMPORT_INITIAL_RESET_SETTING_KEY, true);
  return true;
}

async function prepareFolderStructure(root, subjects, lectures) {
  const folderMap = normalizeFolderMap(await getSetting(IMPORT_MAP_SETTING_KEY));
  const lectureFolders = new Map();
  const preservedHiddenSections = [];
  const sectionDirectories = [];
  let createdFolders = 0;
  const usedSubjectNames = new Set();

  for (const subject of subjects) {
    const savedSubject = folderMap.subjects[subject.id];
    const subjectFolderName = chooseFolderName(
      savedSubject?.folderName,
      subject.name,
      subject.id,
      usedSubjectNames
    );
    const subjectDirectory = await ensureDirectory(root, subjectFolderName);
    if (subjectDirectory.created) createdFolders += 1;
    folderMap.subjects[subject.id] = {
      folderName: subjectFolderName,
      subjectName: subject.name
    };

    for (const section of FOLDER_SECTIONS) {
      if (!sectionIsEnabled(subject, section)) {
        const existingSource = await getExistingDirectory(subjectDirectory.handle, section.sourceName);
        if (existingSource) {
          const removed = await removeEmptyDirectoryTree(existingSource, section.typeName);
          if (!removed) {
            preservedHiddenSections.push({
              subject: subject.name,
              sourceName: section.sourceName,
              typeName: section.typeName
            });
          }
        }
        continue;
      }

      const sourceDirectory = await ensureDirectory(subjectDirectory.handle, section.sourceName);
      if (sourceDirectory.created) createdFolders += 1;
      const typeDirectory = await ensureDirectory(sourceDirectory.handle, section.typeName);
      if (typeDirectory.created) createdFolders += 1;

      const sectionLectures = lectures.filter((lecture) =>
        lecture.subjectId === subject.id
        && lecture.type === section.type
        && (lecture.source === "library" ? "library" : "doctor") === section.source
      );
      const typeWord = section.type === "theory" ? "نظرية" : "عملية";
      const typedPrefix = "محاضرة " + typeWord;
      const genericPrefix = "محاضرة";
      const toNumber = (value) => Number(value.replace(/[٠-٩]/g, (digit) =>
        String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))
      ));
      const numberedFolderMatch = (name) =>
        String(name).match(/^محاضرة(?: (نظرية|عملية))? ([0-9٠-٩]+)$/);
      const getNumber = (name) => {
        const match = numberedFolderMatch(name);
        if (!match || (match[1] && match[1] !== typeWord)) return null;
        const number = toNumber(match[2]);
        return number > 0 ? number : null;
      };
      const getDirectoryNames = async () => {
        const names = new Set();
        for await (const entry of typeDirectory.handle.values()) {
          if (entry.kind === "directory") names.add(entry.name);
        }
        return names;
      };
      const isEmptyDirectory = async (directory) => {
        for await (const entry of directory.values()) return false;
        return true;
      };

      let directoryNames = await getDirectoryNames();
      const usedLectureNames = new Set();
      const mappedLectureNames = new Set();

      const subjectLectures = lectures
        .map((lecture, originalIndex) => ({ lecture, originalIndex }))
        .filter(({ lecture }) => lecture.subjectId === subject.id);
      const allSubjectDatesValid = subjectLectures.every(({ lecture }) =>
        Number.isFinite(Date.parse(lecture.createdAt))
      );
      if (allSubjectDatesValid) {
        subjectLectures.sort((left, right) =>
          Date.parse(left.lecture.createdAt) - Date.parse(right.lecture.createdAt)
          || left.originalIndex - right.originalIndex
        );
      }
      sectionDirectories.push({ subject, section, directory: typeDirectory.handle, lectureCount: sectionLectures.length });
      const sectionLectureIds = new Set(sectionLectures.map((lecture) => lecture.id));
      const orderedSectionLectures = subjectLectures
        .map(({ lecture }) => lecture)
        .filter((lecture) => sectionLectureIds.has(lecture.id));

      for (const [index, lecture] of orderedSectionLectures.entries()) {
        // The lecture's position in StudyFlow is its folder number.
        // This keeps lecture 7 connected to "محاضرة 7", even when folders 1–6 are empty.
        const lectureFolderName = genericPrefix + " " + (index + 1);
        mappedLectureNames.add(lectureFolderName);
        usedLectureNames.add(lectureFolderName);
        const lectureDirectory = await ensureDirectory(typeDirectory.handle, lectureFolderName);
        if (lectureDirectory.created) createdFolders += 1;
        directoryNames.add(lectureFolderName);
        folderMap.lectures[lecture.id] = {
          folderName: lectureFolderName,
          subjectId: subject.id,
          source: section.source,
          type: section.type,
          lectureTitle: lecture.title,
          position: index + 1
        };
        lectureFolders.set(lecture.id, lectureDirectory.handle);
      }

      if (typeof typeDirectory.handle.removeEntry === "function") {
        for (const name of [...directoryNames]) {
          const match = numberedFolderMatch(name);
          if (!match || match[1] !== typeWord || mappedLectureNames.has(name)) continue;
          const existing = await ensureDirectory(typeDirectory.handle, name);
          if (await isEmptyDirectory(existing.handle)) {
            await typeDirectory.handle.removeEntry(name);
            directoryNames.delete(name);
          }
        }
      }

      directoryNames = await getDirectoryNames();

      const existingNumberedNames = [...directoryNames]
        .filter((name) => getNumber(name) !== null);
      const hasGenericNumbering = existingNumberedNames.some((name) =>
        name.startsWith(genericPrefix + " ")
      );
      const hasTypedNumbering = existingNumberedNames.some((name) =>
        name.startsWith(typedPrefix + " ")
      );
      const folderPrefix = hasGenericNumbering || !hasTypedNumbering
        ? genericPrefix
        : typedPrefix;
      const highestExistingNumber = existingNumberedNames.reduce(
        (highest, name) => Math.max(highest, getNumber(name) || 0),
        0
      );
      let nextNumber = highestExistingNumber || directoryNames.size;

      for (let number = 1; number <= 15; number += 1) {
        const placeholderName = genericPrefix + " " + number;
        const placeholderDirectory = await ensureDirectory(typeDirectory.handle, placeholderName);
        if (placeholderDirectory.created) createdFolders += 1;
        directoryNames.add(placeholderName);
      }
    }

    for (const sourceName of ["الدكتور", "المكتبات"]) {
      const hasEnabledSection = FOLDER_SECTIONS.some((section) =>
        section.sourceName === sourceName && sectionIsEnabled(subject, section)
      );
      if (!hasEnabledSection) {
        await removeEmptyDirectoryTree(subjectDirectory.handle, sourceName);
      }
    }
  }

  await setSetting(IMPORT_MAP_SETTING_KEY, folderMap);
  return { folderMap, lectureFolders, sectionDirectories, createdFolders, preservedHiddenSections };
}
export function supportsFolderImport() {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

export async function linkImportDirectory(subjects, lectures) {
  if (!supportsFolderImport()) {
    throw new Error("استيراد المجلدات يحتاج Chrome أو Edge على الكمبيوتر، ولا يعمل حالياً من متصفح الهاتف.");
  }

  const handle = await window.showDirectoryPicker({
    id: "studyflow-import-folder",
    mode: "readwrite"
  });
  await ensureWritePermission(handle);

  const oldHandle = await getSetting(IMPORT_ROOT_SETTING_KEY);
  let sameDirectory = false;
  if (oldHandle && typeof oldHandle.isSameEntry === "function") {
    try { sameDirectory = await oldHandle.isSameEntry(handle); } catch { sameDirectory = false; }
  }

  await setSetting(IMPORT_ROOT_SETTING_KEY, handle);
  if (!sameDirectory) await setSetting(IMPORT_MAP_SETTING_KEY, emptyFolderMap());

  const prepared = await prepareFolderStructure(handle, subjects, lectures);
  return {
    name: handle.name,
    createdFolders: prepared.createdFolders,
    lectureFolders: prepared.lectureFolders.size,
    preservedHiddenSections: prepared.preservedHiddenSections
  };
}

export async function syncImportDirectory(rootHandle, subjects, lectures, permissionRequest = null) {
  if (!rootHandle || rootHandle.kind !== "directory") {
    throw new Error("لا يوجد مجلد استيراد مرتبط. اربط المجلد من صفحة الإعدادات أولاً.");
  }
  if (typeof rootHandle.requestPermission !== "function") {
    throw new Error("تعذّر طلب صلاحية الوصول للمجلد. أعد ربط المجلد من Chrome أو Edge.");
  }

  const request = permissionRequest || rootHandle.requestPermission({ mode: "readwrite" });
  const permission = await request;
  if (permission !== "granted") {
    throw new Error("لم يتم منح StudyFlow صلاحية تعديل مجلد الاستيراد. لم يتم حذف أي ملفات.");
  }

  const prepared = await prepareFolderStructure(rootHandle, subjects, lectures);
  return {
    createdFolders: prepared.createdFolders,
    lectureFolders: prepared.lectureFolders.size,
    preservedHiddenSections: prepared.preservedHiddenSections
  };
}

function isTemporaryOrSystemFile(name) {
  const lower = String(name || "").toLowerCase();
  return name.startsWith(".")
    || ["thumbs.db", "desktop.ini", ".ds_store"].includes(lower)
    || /\.(crdownload|part|tmp|download)$/i.test(lower)
    || lower.startsWith("~$");
}

async function inspectLectureDirectory(directory) {
  const files = [];
  const directories = [];
  for await (const entry of directory.values()) {
    if (entry.kind === "directory") {
      directories.push(entry.name);
    } else if (entry.kind === "file" && !isTemporaryOrSystemFile(entry.name)) {
      files.push(entry);
    }
  }
  return { files, directories };
}

export async function importFilesFromDirectory({ rootHandle, subjects, lectures, attachedLectureIds = [] }) {
  const root = rootHandle;
  if (!root || root.kind !== "directory") {
    throw new Error("اربط مجلد الملفات أولاً، ثم اضغط «استيراد الملفات».");
  }
  if (typeof root.requestPermission !== "function") {
    throw new Error("تعذّر طلب صلاحية الوصول للمجلد. أعد ربط المجلد من Chrome أو Edge.");
  }

  // Request access immediately from the button's user gesture, before any IndexedDB awaits.
  const permissionRequest = root.requestPermission({ mode: "readwrite" });
  const permission = await permissionRequest;
  if (permission !== "granted") {
    throw new Error("لم يتم منح StudyFlow صلاحية الوصول إلى المجلد. اسمح بالوصول ثم أعد المحاولة.");
  }

  const inboxReset = await resetInboxContentsOnce(root);
  const prepared = await prepareFolderStructure(root, subjects, lectures);
  const attached = new Set(attachedLectureIds);
  const activeLectures = lectures.filter((lecture) => prepared.lectureFolders.has(lecture.id));
  const report = {
    imported: 0,
    alreadyAttached: 0,
    empty: 0,
    conflicts: [],
    errors: [],
    createdFolders: prepared.createdFolders,
    checkedLectures: activeLectures.length,
    inspectedFolders: [],
    discoveredFiles: 0,
    preservedHiddenSections: prepared.preservedHiddenSections.length,
    inboxReset,
    createdLectures: 0
  };

  for (const lecture of activeLectures) {
    const directory = prepared.lectureFolders.get(lecture.id);
    if (!directory) {
      report.errors.push({ lecture: lecture.title, reason: "تعذّر تحديد مجلد المحاضرة." });
      continue;
    }

    try {
      const contents = await inspectLectureDirectory(directory);
      const subjectName = subjects.find((subject) => subject.id === lecture.subjectId)?.name || "";
      const folderName = prepared.folderMap.lectures[lecture.id]?.folderName || directory.name;
      report.discoveredFiles += contents.files.length;
      report.inspectedFolders.push({
        subject: subjectName,
        lecture: lecture.title,
        folder: folderName,
        files: contents.files.map((file) => file.name),
        subfolders: contents.directories
      });
      if (contents.directories.length || contents.files.length > 1) {
        const items = [...contents.files.map((file) => file.name), ...contents.directories.map((name) => `مجلد: ${name}`)];
        report.conflicts.push({
          lecture: lecture.title,
          subject: subjects.find((subject) => subject.id === lecture.subjectId)?.name || "",
          items,
          reason: "يجب أن يحتوي مجلد المحاضرة على ملف واحد فقط ومن دون مجلدات فرعية."
        });
        continue;
      }
      if (!contents.files.length) {
        report.empty += 1;
        continue;
      }
      if (attached.has(lecture.id)) {
        report.alreadyAttached += 1;
        continue;
      }

      const file = await contents.files[0].getFile();
      await updateLecture(lecture, { file });
      attached.add(lecture.id);
      report.imported += 1;
    } catch (error) {
      report.errors.push({
        lecture: lecture.title,
        reason: error?.message || "تعذّر قراءة الملف أو حفظه."
      });
    }
  }

  // Import numbered folders that do not yet have a StudyFlow lecture record.
  // Only create the next sequential lecture so empty earlier folders cannot shift existing links.
  for (const sectionInfo of prepared.sectionDirectories) {
    const { subject, section, directory, lectureCount } = sectionInfo;
    let nextPosition = lectureCount + 1;
    while (nextPosition <= 15) {
      const folderName = "محاضرة " + nextPosition;
      let lectureDirectory;
      try {
        lectureDirectory = await directory.getDirectoryHandle(folderName);
      } catch (error) {
        if (error?.name === "NotFoundError") break;
        report.errors.push({ lecture: folderName, reason: error?.message || "تعذّر فتح مجلد المحاضرة." });
        break;
      }
      try {
        const contents = await inspectLectureDirectory(lectureDirectory);
        report.discoveredFiles += contents.files.length;
        report.inspectedFolders.push({
          subject: subject.name,
          lecture: "محاضرة " + nextPosition + " (جديدة)",
          folder: folderName,
          files: contents.files.map((file) => file.name),
          subfolders: contents.directories
        });
        if (contents.directories.length || contents.files.length > 1) {
          report.conflicts.push({
            lecture: "محاضرة " + nextPosition,
            subject: subject.name,
            items: [...contents.files.map((file) => file.name), ...contents.directories.map((name) => "مجلد: " + name)],
            reason: "يجب أن يحتوي مجلد المحاضرة على ملف واحد فقط ومن دون مجلدات فرعية."
          });
          break;
        }
        if (!contents.files.length) break;
        const file = await contents.files[0].getFile();
        const now = new Date(Date.now() + nextPosition).toISOString();
        const title = file.name.replace(/\\.[^.]+$/, "").trim() || ("محاضرة " + nextPosition);
        const record = {
          id: globalThis.crypto?.randomUUID?.() || ("lecture-" + Date.now() + "-" + Math.random().toString(16).slice(2)),
          subjectId: subject.id,
          title,
          type: section.type,
          source: section.source,
          status: "notStarted",
          description: "",
          createdAt: now,
          updatedAt: now
        };
        await addLecture(record, file);
        report.createdLectures += 1;
        report.imported += 1;
        nextPosition += 1;
      } catch (error) {
        report.errors.push({ lecture: "محاضرة " + nextPosition, reason: error?.message || "تعذّر إنشاء المحاضرة أو حفظ ملفها." });
        break;
      }
    }
  }

  return report;
}
