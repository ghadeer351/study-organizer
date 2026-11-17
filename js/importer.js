import { getSetting, setSetting, updateLecture } from "./storage.js";

export const IMPORT_ROOT_SETTING_KEY = "studyFlowImportRootHandle";
const IMPORT_MAP_SETTING_KEY = "studyFlowImportFolderMap";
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

async function prepareFolderStructure(root, subjects, lectures) {
  const folderMap = normalizeFolderMap(await getSetting(IMPORT_MAP_SETTING_KEY));
  const lectureFolders = new Map();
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
      const sourceDirectory = await ensureDirectory(subjectDirectory.handle, section.sourceName);
      if (sourceDirectory.created) createdFolders += 1;
      const typeDirectory = await ensureDirectory(sourceDirectory.handle, section.typeName);
      if (typeDirectory.created) createdFolders += 1;

      const sectionLectures = lectures.filter((lecture) =>
        lecture.subjectId === subject.id
        && lecture.type === section.type
        && (lecture.source === "library" ? "library" : "doctor") === section.source
      );
      const prefix = section.type === "theory" ? "محاضرة نظرية" : "محاضرة عملية";
      const usedLectureNames = new Set();
      const mappedLectureNames = new Set();
      const toNumber = (value) => Number(value.replace(/[٠-٩]/g, (digit) =>
        String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))
      ));
      const titlePattern = new RegExp("^" + prefix + " ([0-9٠-٩]+)$");

      // Map existing StudyFlow lectures first. Their current folders are part
      // of the 15-folder total and must never be duplicated or renamed.
      for (const lecture of sectionLectures) {
        const savedLecture = folderMap.lectures[lecture.id];
        const titleMatch = String(lecture.title || "").trim().match(titlePattern);
        const titleNumber = titleMatch ? toNumber(titleMatch[1]) : 0;
        const defaultFolderName = titleNumber >= 1 && titleNumber <= 15
          ? prefix + " " + titleNumber
          : null;

        let lectureFolderName;
        if (savedLecture?.folderName && !mappedLectureNames.has(savedLecture.folderName)) {
          lectureFolderName = savedLecture.folderName;
        } else if (defaultFolderName && !mappedLectureNames.has(defaultFolderName)) {
          lectureFolderName = defaultFolderName;
        } else {
          lectureFolderName = chooseFolderName(
            undefined,
            lecture.title,
            lecture.id,
            usedLectureNames
          );
        }

        mappedLectureNames.add(lectureFolderName);
        usedLectureNames.add(lectureFolderName);
        const lectureDirectory = await ensureDirectory(typeDirectory.handle, lectureFolderName);
        if (lectureDirectory.created) createdFolders += 1;
        folderMap.lectures[lecture.id] = {
          folderName: lectureFolderName,
          subjectId: subject.id,
          source: section.source,
          type: section.type,
          lectureTitle: lecture.title
        };
        lectureFolders.set(lecture.id, lectureDirectory.handle);
      }

      const getDirectoryNames = async () => {
        const names = new Set();
        for await (const entry of typeDirectory.handle.values()) {
          if (entry.kind === "directory") names.add(entry.name);
        }
        return names;
      };
      const isEmptyDirectory = async (directory) => {
        for await (const entry of directory.values()) {
          return false;
        }
        return true;
      };
      const placeholderNumber = (name) => {
        const match = String(name).match(titlePattern);
        if (!match) return null;
        const number = toNumber(match[1]);
        return number >= 1 && number <= 15 ? number : null;
      };

      // Keep exactly 15 lecture folders in total, counting existing lecture
      // folders. Prefer slots after the highest numbered lecture so the next
      // automatically named lecture already has a matching folder.
      const highestTitleNumber = sectionLectures.reduce((highest, lecture) => {
        const match = String(lecture.title || "").trim().match(titlePattern);
        return match ? Math.max(highest, toNumber(match[1])) : highest;
      }, 0);
      const preferredPlaceholderNames = [
        ...Array.from(
          { length: Math.max(0, 15 - highestTitleNumber) },
          (_, index) => prefix + " " + (highestTitleNumber + index + 1)
        ),
        ...Array.from(
          { length: Math.min(15, highestTitleNumber) },
          (_, index) => prefix + " " + (index + 1)
        )
      ];

      let directoryNames = await getDirectoryNames();
      const fixedFolderCount = [...directoryNames].filter((name) =>
        placeholderNumber(name) === null || mappedLectureNames.has(name)
      ).length;
      const neededPlaceholderCount = Math.max(0, 15 - fixedFolderCount);
      const desiredPlaceholderNames = new Set(
        preferredPlaceholderNames
          .filter((name) => !mappedLectureNames.has(name))
          .slice(0, neededPlaceholderCount)
      );

      // The previous version could leave 15 new placeholders beside folders
      // that already belonged to existing lectures. Remove only surplus,
      // empty generated placeholders; never remove a folder containing data.
      if (directoryNames.size > 15 && typeof typeDirectory.handle.removeEntry === "function") {
        const surplusPlaceholders = [...directoryNames]
          .filter((name) =>
            placeholderNumber(name) !== null
            && !mappedLectureNames.has(name)
            && !desiredPlaceholderNames.has(name)
          )
          .sort((a, b) => placeholderNumber(b) - placeholderNumber(a));

        for (const name of surplusPlaceholders) {
          if (directoryNames.size <= 15) break;
          const existing = await ensureDirectory(typeDirectory.handle, name);
          if (await isEmptyDirectory(existing.handle)) {
            await typeDirectory.handle.removeEntry(name);
            directoryNames.delete(name);
          }
        }
      }

      // Add only the missing slots. Existing non-empty folders are preserved,
      // even if that means the section temporarily contains more than 15.
      for (const name of [...desiredPlaceholderNames, ...preferredPlaceholderNames]) {
        if (directoryNames.size >= 15) break;
        if (directoryNames.has(name)) continue;
        const placeholderDirectory = await ensureDirectory(typeDirectory.handle, name);
        if (placeholderDirectory.created) createdFolders += 1;
        directoryNames.add(name);
      }
    }
  }

  await setSetting(IMPORT_MAP_SETTING_KEY, folderMap);
  return { folderMap, lectureFolders, createdFolders };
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
    lectureFolders: prepared.lectureFolders.size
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

  const prepared = await prepareFolderStructure(root, subjects, lectures);
  const attached = new Set(attachedLectureIds);
  const report = {
    imported: 0,
    alreadyAttached: 0,
    empty: 0,
    conflicts: [],
    errors: [],
    createdFolders: prepared.createdFolders,
    checkedLectures: lectures.length
  };

  for (const lecture of lectures) {
    const directory = prepared.lectureFolders.get(lecture.id);
    if (!directory) {
      report.errors.push({ lecture: lecture.title, reason: "تعذّر تحديد مجلد المحاضرة." });
      continue;
    }

    try {
      const contents = await inspectLectureDirectory(directory);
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

  return report;
}
