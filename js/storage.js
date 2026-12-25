const DATABASE_NAME = "StudyFlowDB";
const DATABASE_VERSION = 11;
const SYNC_JOURNAL_STORE = "syncJournal";
const SYNC_JOURNAL_META_STORE = "syncMetadata";

const STORES = {
  subjects: "subjects",
  lectures: "lectures",
  grades: "grades",
  attachments: "attachments",
  subjectCourseAttachments: "subjectCourseAttachments",
  subjectCourseFiles: "subjectCourseFiles",
  settings: "settings",
  legacyRecords: "legacyRecords",
  appointments: "appointments",
  lectureContents: "lectureContents",
  secondaryAttachments: "secondaryAttachments"
};

const LECTURE_STATUSES = new Set(["notStarted", "needsReview", "mastered"]);
const LEGACY_IN_PROGRESS_STATUS = "inProgress";
const LECTURE_TYPES = new Set(["theory", "practical"]);
const LECTURE_SOURCES = new Set(["doctor", "library"]);
let database;
let openingDatabase;

export class StorageError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "StorageError";
    this.cause = cause;
  }
}

function storageError(action, cause) {
  if (cause instanceof StorageError) return cause;
  const detail = cause?.name === "QuotaExceededError"
    ? "مساحة التخزين في المتصفح ممتلئة."
    : "تعذّر إكمال العملية في قاعدة البيانات.";
  return new StorageError(`${action} ${detail} لم يتم تأكيد أي تغيير في الواجهة.`, cause);
}

function createIndex(store, name, keyPath) {
  if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, { unique: false });
}

function createStore(db, transaction, name, options = { keyPath: "id" }) {
  return db.objectStoreNames.contains(name)
    ? transaction.objectStore(name)
    : db.createObjectStore(name, options);
}

function archiveRecord(store, kind, id, record, reason) {
  store.put({ id: `${kind}:${id}`, kind, record, reason, archivedAt: new Date().toISOString() });
}

function migrateVersionOne(request, transaction) {
  const db = request.result;
  const units = transaction.objectStore("units");
  const lectures = transaction.objectStore(STORES.lectures);
  const legacy = transaction.objectStore(STORES.legacyRecords);
  const unitsById = new Map();

  const unitCursor = units.openCursor();
  unitCursor.onerror = () => transaction.abort();
  unitCursor.onsuccess = () => {
    const cursor = unitCursor.result;
    if (cursor) {
      unitsById.set(cursor.value.id, cursor.value);
      archiveRecord(legacy, "unit", cursor.value.id, cursor.value, "Unit metadata was retained because study state and review date do not map to individual lectures.");
      cursor.continue();
      return;
    }

    const lectureCursor = lectures.openCursor();
    lectureCursor.onerror = () => transaction.abort();
    lectureCursor.onsuccess = () => {
      const lecture = lectureCursor.result;
      if (!lecture) {
        db.deleteObjectStore("units");
        return;
      }

      const oldRecord = lecture.value;
      const unit = unitsById.get(oldRecord.unitId);
      const subjectId = oldRecord.subjectId || unit?.subjectId;
      const title = oldRecord.title || oldRecord.name;
      const type = LECTURE_TYPES.has(oldRecord.type) ? oldRecord.type : null;
      const status = oldRecord.status === LEGACY_IN_PROGRESS_STATUS
        ? "notStarted"
        : LECTURE_STATUSES.has(oldRecord.status)
          ? oldRecord.status
        : oldRecord.completed === true ? "mastered" : null;

      if (subjectId && title && type && status) {
        const now = new Date().toISOString();
        lecture.update({
          id: oldRecord.id,
          subjectId,
          title,
          type,
          status,
          description: oldRecord.description || oldRecord.notes || "",
          createdAt: oldRecord.createdAt || now,
          updatedAt: oldRecord.updatedAt || now
        });
      } else {
        const reason = !unit && !oldRecord.subjectId
          ? "The lecture has no recoverable subject relationship."
          : !type
            ? "The old record did not identify a theory or practical lecture."
            : "An incomplete lecture did not record enough information to infer a study state.";
        archiveRecord(legacy, "lecture", oldRecord.id, oldRecord, reason);
        lecture.delete();
      }
      lecture.continue();
    };
  };
}

function migrateInProgressLectures(lectures, transaction) {
  const request = lectures.openCursor();
  request.onerror = () => transaction.abort();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    if (cursor.value.status === LEGACY_IN_PROGRESS_STATUS) {
      cursor.update({ ...cursor.value, status: "notStarted" });
    }
    cursor.continue();
  };
}

function defaultAppointments(subjectId) {
  return [
    { id: `${subjectId}:theoretical-exam`, subjectId, title: "موعد الامتحان النظري", date: "", details: "" },
    { id: `${subjectId}:practical-exam`, subjectId, title: "موعد الامتحان العملي", date: "", details: "" }
  ];
}

function migrateAppointments(subjects, appointments, transaction) {
  const request = subjects.openCursor();
  request.onerror = () => transaction.abort();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const subjectId = cursor.value.id;
    for (const appointment of defaultAppointments(subjectId)) {
      const lookup = appointments.get(appointment.id);
      lookup.onsuccess = () => {
        if (!lookup.result) appointments.add(appointment);
      };
    }

    cursor.continue();
  };
}

function migrateCourseFiles(legacyStore, filesStore, transaction) {
  const request = legacyStore.openCursor();
  request.onerror = () => transaction.abort();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const record = cursor.value;
    if (record?.blob && record.subjectId) {
      filesStore.add({ ...record, id: record.id || `${record.subjectId}:${Date.now()}` });
    }
    cursor.continue();
  };
}

export function openDatabase() {
  if (database) return Promise.resolve(database);
  if (openingDatabase) return openingDatabase;
  if (!("indexedDB" in globalThis)) {
    return Promise.reject(new StorageError("قاعدة بيانات المتصفح غير متاحة. افتح التطبيق في متصفح يدعم IndexedDB."));
  }

  openingDatabase = new Promise((resolve, reject) => {
    let settled = false;
    let request;
    try {
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      reject(storageError("تعذّر فتح قاعدة البيانات.", error));
      return;
    }

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const transaction = request.transaction;
      const hadUnits = db.objectStoreNames.contains("units");
      createStore(db, transaction, STORES.subjects);
      const lectures = createStore(db, transaction, STORES.lectures);
      const grades = createStore(db, transaction, STORES.grades);
      const attachments = createStore(db, transaction, STORES.attachments, { keyPath: "lectureId" });
      createStore(db, transaction, STORES.subjectCourseAttachments, { keyPath: "subjectId" });
      const subjectCourseFiles = createStore(db, transaction, STORES.subjectCourseFiles);
      createStore(db, transaction, STORES.settings);
      const legacyRecords = createStore(db, transaction, STORES.legacyRecords);
      const appointments = createStore(db, transaction, STORES.appointments);
      const lectureContents = createStore(db, transaction, STORES.lectureContents, { keyPath: "lectureId" });
      const secondaryAttachments = createStore(db, transaction, STORES.secondaryAttachments);
      createIndex(secondaryAttachments, "lectureId", "lectureId");
      createIndex(lectures, "subjectId", "subjectId");
      createIndex(lectures, "type", "type");
      createIndex(lectures, "status", "status");
      if (event.oldVersion < 3 && lectures.indexNames.contains("unitId")) {
        lectures.deleteIndex("unitId");
      }
      createIndex(grades, "subjectId", "subjectId");
      createIndex(attachments, "id", "id");
      createIndex(legacyRecords, "kind", "kind");
      createIndex(appointments, "subjectId", "subjectId");
      createIndex(subjectCourseFiles, "subjectId", "subjectId");
      createIndex(lectureContents, "subjectId", "subjectId");
      if (event.oldVersion < 2 && hadUnits) migrateVersionOne(request, transaction);
      if (event.oldVersion < 6) migrateInProgressLectures(lectures, transaction);
      if (event.oldVersion < 7) migrateAppointments(transaction.objectStore(STORES.subjects), appointments, transaction);
      if (event.oldVersion < 8) migrateCourseFiles(transaction.objectStore(STORES.subjectCourseAttachments), subjectCourseFiles, transaction);
      if (event.oldVersion < 11) {
        const journal = createStore(db, transaction, SYNC_JOURNAL_STORE, { keyPath: "sequence", autoIncrement: true });
        createIndex(journal, "status", "status");
        createIndex(journal, "createdAt", "createdAt");
        createIndex(journal, "recordKey", ["storeName", "recordId"]);
        createStore(db, transaction, SYNC_JOURNAL_META_STORE, { keyPath: "key" });
      }
      // Version 11 adds only independent sync metadata stores; existing records are untouched.
    };

    request.onblocked = () => {
      settled = true;
      reject(new StorageError("تحديث قاعدة البيانات متوقف. أغلق علامات StudyFlow الأخرى ثم أعد المحاولة."));
    };
    request.onerror = () => {
      settled = true;
      reject(storageError("تعذّر فتح قاعدة البيانات.", request.error));
    };
    request.onsuccess = () => {
      const opened = request.result;
      if (settled) {
        opened.close();
        return;
      }
      database = opened;
      opened.onversionchange = () => {
        opened.close();
        if (database === opened) database = undefined;
        openingDatabase = undefined;
      };
      settled = true;
      resolve(opened);
    };
  }).finally(() => {
    openingDatabase = undefined;
  });

  return openingDatabase;
}

function transact(storeNames, mode, action, operation) {
  return openDatabase().then((db) => new Promise((resolve, reject) => {
    let transaction;
    let result;
    try {
      const transactionStores = mode === "readwrite" && !storeNames.includes(SYNC_JOURNAL_STORE)
        ? [...new Set([...storeNames, SYNC_JOURNAL_STORE])]
        : storeNames;
      transaction = db.transaction(transactionStores, mode);
      transaction.oncomplete = () => {
        resolve(result);
        if (mode === "readwrite" && typeof globalThis.dispatchEvent === "function"
          && typeof globalThis.CustomEvent === "function") {
          globalThis.dispatchEvent(new CustomEvent("studyflow:local-change", { detail: { storeNames: [...storeNames] } }));
        }
      };
      transaction.onabort = () => reject(storageError(action, transaction.error));
      transaction.onerror = () => reject(storageError(action, transaction.error));
      operation(transaction, (value) => { result = value; });
    } catch (error) {
      if (transaction) {
        try { transaction.abort(); } catch { /* The transaction may already be inactive. */ }
      }
      reject(storageError(action, error));
    }
  }));
}

function recordSyncChange(transaction, storeName, recordId, operation) {
  // Device-local settings (including browser handles and local preferences) never leave this device.
  if (storeName === STORES.settings) return;
  if (!Object.hasOwn(STORES, storeName)) throw new TypeError(`Unsupported sync store: ${storeName}`);
  if ((typeof recordId !== "string" && typeof recordId !== "number") || String(recordId).length === 0) {
    throw new TypeError("A sync journal entry requires a valid record key.");
  }
  transaction.objectStore(SYNC_JOURNAL_STORE).add({
    storeName, recordId: String(recordId), operation,
    createdAt: new Date().toISOString(), origin: "local", status: "pending", attempts: 0,
    leaseUntil: null, lastError: null
  });
}

function getAll(storeName, indexName, key) {
  return transact([storeName], "readonly", "تعذّر تحميل البيانات.", (transaction, setResult) => {
    const store = transaction.objectStore(storeName);
    const request = indexName ? store.index(indexName).getAll(key) : store.getAll();
    request.onsuccess = () => setResult(request.result);
  });
}

function getById(storeName, id) {
  return transact([storeName], "readonly", "تعذّر تحميل السجل.", (transaction, setResult) => {
    const request = transaction.objectStore(storeName).get(id);
    request.onsuccess = () => setResult(request.result);
  });
}

function add(storeName, record, action) {
  if (!record?.id || typeof record.id !== "string") {
    return Promise.reject(new StorageError("تعذّرت إضافة السجل: المعرّف غير صالح."));
  }
  return transact([storeName], "readwrite", action, (transaction, setResult) => {
    const request = transaction.objectStore(storeName).add(record);
    request.onsuccess = () => {
      recordSyncChange(transaction, storeName, record.id, "upsert");
      setResult(request.result);
    };
  });
}

function update(storeName, record, action) {
  if (!record?.id || typeof record.id !== "string") {
    return Promise.reject(new StorageError("تعذّر تحديث السجل: المعرّف غير صالح."));
  }
  return transact([storeName], "readwrite", action, (transaction, setResult) => {
    const store = transaction.objectStore(storeName);
    const lookup = store.get(record.id);
    lookup.onsuccess = () => {
      if (!lookup.result) {
        transaction.abort();
        return;
      }
      const request = store.put(record);
      request.onsuccess = () => {
        recordSyncChange(transaction, storeName, record.id, "upsert");
        setResult(request.result);
      };
    };
  });
}

function remove(storeName, id, action) {
  if (typeof id !== "string" || !id) {
    return Promise.reject(new StorageError("تعذّر حذف السجل: المعرّف غير صالح."));
  }
  return transact([storeName], "readwrite", action, (transaction) => {
    transaction.objectStore(storeName).delete(id);
    recordSyncChange(transaction, storeName, id, "delete");
  });
}

function validateLecture(record) {
  if (!record?.id || typeof record.id !== "string" || !record.subjectId
    || !LECTURE_TYPES.has(record.type) || !LECTURE_STATUSES.has(record.status)
    || (record.source !== undefined && !LECTURE_SOURCES.has(record.source))
    || typeof record.title !== "string" || !record.title.trim()) {
    return Promise.reject(new StorageError("بيانات المحاضرة غير صالحة. راجع الاسم والنوع والحالة."));
  }
  return null;
}

export const getSubjects = () => getAll(STORES.subjects);
export const getSubject = (id) => getById(STORES.subjects, id);
export function addSubject(record) {
  if (!record?.id || typeof record.id !== "string") {
    return Promise.reject(new StorageError("تعذّرت إضافة المادة: المعرّف غير صالح."));
  }
  return transact([STORES.subjects, STORES.appointments], "readwrite", "تعذّرت إضافة المادة ومواعيدها.", (transaction, setResult) => {
    transaction.objectStore(STORES.subjects).add(record);
    recordSyncChange(transaction, STORES.subjects, record.id, "upsert");
    for (const appointment of defaultAppointments(record.id)) {
      transaction.objectStore(STORES.appointments).add(appointment);
      recordSyncChange(transaction, STORES.appointments, appointment.id, "upsert");
    }
    setResult(record.id);
  });
}
export const updateSubject = (record) => update(STORES.subjects, record, "تعذّر تحديث المادة.");

export function deleteSubject(id) {
  if (typeof id !== "string" || !id) {
    return Promise.reject(new StorageError("تعذّر حذف المادة: المعرّف غير صالح."));
  }
  return transact(
    [STORES.subjects, STORES.lectures, STORES.grades, STORES.attachments, STORES.subjectCourseAttachments, STORES.subjectCourseFiles, STORES.appointments, STORES.lectureContents, STORES.secondaryAttachments],
    "readwrite",
    "تعذّر حذف المادة وسجلاتها المرتبطة.",
    (transaction) => {
      for (const storeName of [STORES.lectures, STORES.grades]) {
        const cursorRequest = transaction.objectStore(storeName).index("subjectId").openCursor(id);
        cursorRequest.onsuccess = () => {
          if (cursorRequest.result) {
            if (storeName === STORES.lectures) {
              const lectureId = cursorRequest.result.value.id;
              transaction.objectStore(STORES.attachments).delete(lectureId);
              recordSyncChange(transaction, STORES.attachments, lectureId, "delete");
              transaction.objectStore(STORES.lectureContents).delete(lectureId);
              recordSyncChange(transaction, STORES.lectureContents, lectureId, "delete");
              const secondaryCursor = transaction.objectStore(STORES.secondaryAttachments).index("lectureId").openCursor(cursorRequest.result.value.id);
              secondaryCursor.onerror = () => transaction.abort();
              secondaryCursor.onsuccess = () => {
                if (secondaryCursor.result) {
                  recordSyncChange(transaction, STORES.secondaryAttachments, secondaryCursor.result.value.id, "delete");
                  secondaryCursor.result.delete();
                  secondaryCursor.result.continue();
                }
              };
            }
            recordSyncChange(transaction, storeName, cursorRequest.result.value.id, "delete");
            cursorRequest.result.delete();
            cursorRequest.result.continue();
          }
        };
      }
      transaction.objectStore(STORES.subjects).delete(id);
      recordSyncChange(transaction, STORES.subjects, id, "delete");
      transaction.objectStore(STORES.subjectCourseAttachments).delete(id);
      recordSyncChange(transaction, STORES.subjectCourseAttachments, id, "delete");
      const courseFileCursor = transaction.objectStore(STORES.subjectCourseFiles).index("subjectId").openCursor(id);
      courseFileCursor.onsuccess = () => {
        if (courseFileCursor.result) {
          recordSyncChange(transaction, STORES.subjectCourseFiles, courseFileCursor.result.value.id, "delete");
          courseFileCursor.result.delete();
          courseFileCursor.result.continue();
        }
      };
      const appointmentCursor = transaction.objectStore(STORES.appointments).index("subjectId").openCursor(id);
      appointmentCursor.onsuccess = () => {
        if (appointmentCursor.result) {
          recordSyncChange(transaction, STORES.appointments, appointmentCursor.result.value.id, "delete");
          appointmentCursor.result.delete();
          appointmentCursor.result.continue();
        }
      };
    }
  );
}

export const getLectures = () => getAll(STORES.lectures);
export const getLecturesForSubject = (subjectId) => getAll(STORES.lectures, "subjectId", subjectId);
export const getLecture = (id) => getById(STORES.lectures, id);

function validateAttachment(file) {
  if (file === undefined || file === null) return null;
  if (!(file instanceof Blob) || typeof file.name !== "string" || !file.name.trim()) {
    return Promise.reject(new StorageError("الملف المحدد غير صالح. اختر ملفاً آخر."));
  }
  return null;
}

function makeAttachmentRecord(file) {
  return {
    id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    lastModified: Number(file.lastModified) || 0,
    blob: file
  };
}

function makeAttachment(lectureId, file) {
  return { ...makeAttachmentRecord(file), lectureId };
}

export function getLectureAttachments() {
  return transact([STORES.attachments], "readonly", "تعذّر تحميل مرفقات المحاضرات.", (transaction, setResult) => {
    const records = [];
    const request = transaction.objectStore(STORES.attachments).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        setResult(records);
        return;
      }
      const { blob, ...metadata } = cursor.value;
      records.push(metadata);
      cursor.continue();
    };
  });
}

export const getLectureAttachment = (lectureId) => getById(STORES.attachments, lectureId);

export function getSubjectCourseAttachments() {
  return transact([STORES.subjectCourseFiles], "readonly", "تعذّر تحميل ملفات الدورات.", (transaction, setResult) => {
    const records = [];
    const request = transaction.objectStore(STORES.subjectCourseFiles).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        setResult(records);
        return;
      }
      const { blob, ...metadata } = cursor.value;
      records.push(metadata);
      cursor.continue();
    };
  });
}

export const getSubjectCourseAttachment = (subjectId) => getSubjectCourseFiles(subjectId);

export function getSubjectCourseFiles(subjectId) {
  return transact([STORES.subjectCourseFiles], "readonly", "تعذّر تحميل ملفات الدورات.", (transaction, setResult) => {
    const request = transaction.objectStore(STORES.subjectCourseFiles).index("subjectId").getAll(subjectId);
    request.onsuccess = () => setResult(request.result);
  });
}

export function setSubjectCourseAttachments(subjectId, files) {
  if (typeof subjectId !== "string" || !subjectId) {
    return Promise.reject(new StorageError("تعذّر حفظ ملف الدورات: معرّف المادة غير صالح."));
  }
  if (!Array.isArray(files) || !files.length) {
    return Promise.reject(new StorageError("اختر ملفاً واحداً على الأقل."));
  }
  for (const file of files) {
    const attachmentError = validateAttachment(file);
    if (attachmentError) return attachmentError;
  }
  return transact(
    [STORES.subjects, STORES.subjectCourseFiles],
    "readwrite",
    "تعذّر حفظ ملفات الدورات للمادة.",
    (transaction, setResult) => {
      const subjects = transaction.objectStore(STORES.subjects);
      const lookup = subjects.get(subjectId);
      lookup.onsuccess = () => {
        if (!lookup.result) {
          transaction.abort();
          return;
        }
        const store = transaction.objectStore(STORES.subjectCourseFiles);
        for (const file of files) {
          const attachment = { ...makeAttachmentRecord(file), subjectId };
          store.add(attachment);
          recordSyncChange(transaction, STORES.subjectCourseFiles, attachment.id, "upsert");
        }
        setResult(subjectId);
      };
    }
  );
}

export const setSubjectCourseAttachment = (subjectId, file) => setSubjectCourseAttachments(subjectId, [file]);
export const deleteSubjectCourseFile = (id) => remove(STORES.subjectCourseFiles, id, "تعذّر حذف ملف الدورات.");

export function addLecture(record, file) {
  const lectureError = validateLecture(record);
  if (lectureError) return lectureError;
  const attachmentError = validateAttachment(file);
  if (attachmentError) return attachmentError;
  return transact(
    [STORES.lectures, STORES.attachments],
    "readwrite",
    "تعذّرت إضافة المحاضرة والملف المرفق.",
    (transaction, setResult) => {
      const request = transaction.objectStore(STORES.lectures).add(record);
      request.onsuccess = () => {
        recordSyncChange(transaction, STORES.lectures, record.id, "upsert");
        if (file) {
          transaction.objectStore(STORES.attachments).add(makeAttachment(record.id, file));
          recordSyncChange(transaction, STORES.attachments, record.id, "upsert");
        }
        setResult(request.result);
      };
    }
  );
}

export function updateLecture(record, options = {}) {
  const lectureError = validateLecture(record);
  if (lectureError) return lectureError;
  const attachmentError = validateAttachment(options.file);
  if (attachmentError) return attachmentError;
  return transact(
    [STORES.lectures, STORES.attachments, STORES.lectureContents],
    "readwrite",
    "تعذّر تحديث المحاضرة والملف المرفق.",
    (transaction, setResult) => {
      const lectures = transaction.objectStore(STORES.lectures);
      const lookup = lectures.get(record.id);
      lookup.onsuccess = () => {
        if (!lookup.result) {
          transaction.abort();
          return;
        }
        const attachments = transaction.objectStore(STORES.attachments);
        if (options.file) {
          attachments.put(makeAttachment(record.id, options.file));
          recordSyncChange(transaction, STORES.attachments, record.id, "upsert");
          transaction.objectStore(STORES.lectureContents).delete(record.id);
          recordSyncChange(transaction, STORES.lectureContents, record.id, "delete");
        } else if (options.removeAttachment) {
          attachments.delete(record.id);
          recordSyncChange(transaction, STORES.attachments, record.id, "delete");
          transaction.objectStore(STORES.lectureContents).delete(record.id);
          recordSyncChange(transaction, STORES.lectureContents, record.id, "delete");
        }
        const updateRequest = lectures.put(record);
        updateRequest.onsuccess = () => {
          recordSyncChange(transaction, STORES.lectures, record.id, "upsert");
          setResult(updateRequest.result);
        };
      };
    }
  );
}

export function deleteLecture(id) {
  if (typeof id !== "string" || !id) {
    return Promise.reject(new StorageError("تعذّر حذف المحاضرة: المعرّف غير صالح."));
  }
  return transact(
    [STORES.lectures, STORES.attachments, STORES.lectureContents, STORES.secondaryAttachments],
    "readwrite",
    "تعذّر حذف المحاضرة ومرفقاتها.",
    (transaction) => {
      transaction.objectStore(STORES.lectures).delete(id);
      recordSyncChange(transaction, STORES.lectures, id, "delete");
      transaction.objectStore(STORES.attachments).delete(id);
      recordSyncChange(transaction, STORES.attachments, id, "delete");
      transaction.objectStore(STORES.lectureContents).delete(id);
      recordSyncChange(transaction, STORES.lectureContents, id, "delete");
      const secondary = transaction.objectStore(STORES.secondaryAttachments).index("lectureId").openCursor(id);
      secondary.onerror = () => transaction.abort();
      secondary.onsuccess = () => {
        if (secondary.result) {
          recordSyncChange(transaction, STORES.secondaryAttachments, secondary.result.value.id, "delete");
          secondary.result.delete();
          secondary.result.continue();
        }
      };
    }
  );
}


export function deleteLecturesForSection({ subjectId, type, source }) {
  if (typeof subjectId !== "string" || !subjectId
    || !LECTURE_TYPES.has(type) || !LECTURE_SOURCES.has(source)) {
    return Promise.reject(new StorageError("تعذّر حذف محاضرات القسم: بيانات المادة أو القسم غير صالحة."));
  }
  return transact(
    [STORES.lectures, STORES.attachments, STORES.lectureContents, STORES.secondaryAttachments],
    "readwrite",
    "تعذّر حذف محاضرات القسم ومرفقاتها.",
    (transaction, setResult) => {
      const lectures = transaction.objectStore(STORES.lectures);
      const attachments = transaction.objectStore(STORES.attachments);
      const contents = transaction.objectStore(STORES.lectureContents);
      const secondary = transaction.objectStore(STORES.secondaryAttachments);
      const request = lectures.index("subjectId").openCursor(subjectId);
      let deletedCount = 0;
      request.onerror = () => transaction.abort();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          setResult(deletedCount);
          return;
        }
        const lecture = cursor.value;
        if (lecture.type === type && (lecture.source === "library" ? "library" : "doctor") === source) {
          deletedCount += 1;
          const lectureId = lecture.id;
          recordSyncChange(transaction, STORES.lectures, lectureId, "delete");
          cursor.delete();
          attachments.delete(lectureId);
          recordSyncChange(transaction, STORES.attachments, lectureId, "delete");
          contents.delete(lectureId);
          recordSyncChange(transaction, STORES.lectureContents, lectureId, "delete");
          const secondaryCursor = secondary.index("lectureId").openCursor(lectureId);
          secondaryCursor.onerror = () => transaction.abort();
          secondaryCursor.onsuccess = () => {
            if (secondaryCursor.result) {
              recordSyncChange(transaction, STORES.secondaryAttachments, secondaryCursor.result.value.id, "delete");
              secondaryCursor.result.delete();
              secondaryCursor.result.continue();
            }
          };
        }
        cursor.continue();
      };
    }
  );
}



export function getSecondaryLectureAttachments(lectureId = null) {
  return transact([STORES.secondaryAttachments], "readonly", "تعذّر تحميل الملفات الثانوية للمحاضرة.", (transaction, setResult) => {
    const store = transaction.objectStore(STORES.secondaryAttachments);
    const request = lectureId
      ? store.index("lectureId").getAll(lectureId)
      : store.getAll();
    request.onsuccess = () => setResult(request.result.map(({ blob, ...metadata }) => metadata));
  });
}

export const getSecondaryLectureAttachment = (id) => getById(STORES.secondaryAttachments, id);

export function addSecondaryLectureAttachments(lectureId, files) {
  if (typeof lectureId !== "string" || !lectureId || !Array.isArray(files) || !files.length) {
    return Promise.reject(new StorageError("اختر ملفاً واحداً على الأقل للمحاضرة."));
  }
  for (const file of files) {
    const invalid = validateAttachment(file);
    if (invalid) return invalid;
  }
  return transact([STORES.lectures, STORES.secondaryAttachments], "readwrite", "تعذّر حفظ الملفات الثانوية للمحاضرة.", (transaction, setResult) => {
    const lookup = transaction.objectStore(STORES.lectures).get(lectureId);
    lookup.onsuccess = () => {
      if (!lookup.result) { transaction.abort(); return; }
      const store = transaction.objectStore(STORES.secondaryAttachments);
      for (const file of files) {
        const record = { ...makeAttachmentRecord(file), lectureId, displayName: "ملف ثانوي" };
        store.add(record);
        recordSyncChange(transaction, STORES.secondaryAttachments, record.id, "upsert");
      }
      setResult(lectureId);
    };
  });
}

export function renameSecondaryLectureAttachment(id, displayName) {
  const name = typeof displayName === "string" ? displayName.trim().slice(0, 120) : "";
  if (!id || !name) return Promise.reject(new StorageError("اكتب اسماً صالحاً للملف."));
  return transact([STORES.secondaryAttachments], "readwrite", "تعذّر إعادة تسمية الملف الثانوي.", (transaction, setResult) => {
    const store = transaction.objectStore(STORES.secondaryAttachments);
    const lookup = store.get(id);
    lookup.onsuccess = () => {
      if (!lookup.result) { transaction.abort(); return; }
      store.put({ ...lookup.result, displayName: name });
      recordSyncChange(transaction, STORES.secondaryAttachments, id, "upsert");
      setResult(id);
    };
  });
}

export const deleteSecondaryLectureAttachment = (id) => remove(STORES.secondaryAttachments, id, "تعذّر حذف الملف الثانوي.");

export function getLectureContent(lectureId) {
  return getById(STORES.lectureContents, lectureId);
}

export function saveLectureContent(record) {
  if (!record || typeof record.lectureId !== "string" || !record.lectureId
    || typeof record.subjectId !== "string" || !record.subjectId
    || typeof record.text !== "string" || !record.text.trim()
    || record.text.length > 1500000) {
    return Promise.reject(new StorageError("محتوى المحاضرة المستخرج غير صالح أو يتجاوز الحد المسموح."));
  }
  return transact([STORES.lectures, STORES.lectureContents], "readwrite", "تعذّر حفظ النص المستخرج للمحاضرة.", (transaction, setResult) => {
    const lookup = transaction.objectStore(STORES.lectures).get(record.lectureId);
    lookup.onsuccess = () => {
      if (!lookup.result || lookup.result.subjectId !== record.subjectId) {
        transaction.abort();
        return;
      }
      transaction.objectStore(STORES.lectureContents).put({
        lectureId: record.lectureId, subjectId: record.subjectId, fileName: String(record.fileName || "").slice(0, 255),
        text: record.text, pagesExtracted: Number(record.pagesExtracted) || 0, totalPages: Number(record.totalPages) || 0,
        truncated: record.truncated === true, characterCount: record.text.length, sourceSize: Number(record.sourceSize) || 0,
        contentHash: String(record.contentHash || "").slice(0, 128),
        extractedAt: new Date().toISOString(), sourceModifiedAt: record.sourceModifiedAt || ""
      });
      recordSyncChange(transaction, STORES.lectureContents, record.lectureId, "upsert");
      setResult(record.lectureId);
    };
  });
}

export function clearLectureContents() {
  return transact([STORES.lectureContents], "readwrite", "تعذّر حذف النصوص المستخرجة.", (transaction) => {
    const store = transaction.objectStore(STORES.lectureContents);
    const request = store.openCursor();
    request.onerror = () => transaction.abort();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      recordSyncChange(transaction, STORES.lectureContents, cursor.value.lectureId, "delete");
      cursor.delete();
      cursor.continue();
    };
  });
}

export function deleteLectureContent(lectureId) {
  return remove(STORES.lectureContents, lectureId, "تعذّر حذف النص المستخرج للمحاضرة.");
}

export const getGrades = () => getAll(STORES.grades);
export const getGradesForSubject = (subjectId) => getAll(STORES.grades, "subjectId", subjectId);
export const getGrade = (id) => getById(STORES.grades, id);
export const addGrade = (record) => add(STORES.grades, record, "تعذّرت إضافة الدرجة.");
export const updateGrade = (record) => update(STORES.grades, record, "تعذّر تحديث الدرجة.");
export const deleteGrade = (id) => remove(STORES.grades, id, "تعذّر حذف الدرجة.");

function validateAppointment(record) {
  const isPersonalEvent = record?.kind === "personal";
  if (!record?.id || typeof record.id !== "string" || (!isPersonalEvent && !record.subjectId)
    || typeof record.title !== "string" || !record.title.trim()
    || typeof record.date !== "string" || typeof record.details !== "string") {
    return Promise.reject(new StorageError("بيانات الموعد غير صالحة. راجع الاسم والتاريخ والتفاصيل."));
  }
  return null;
}

export const getAppointments = () => getAll(STORES.appointments);
export const getAppointmentsForSubject = (subjectId) => getAll(STORES.appointments, "subjectId", subjectId);
export function addAppointment(record) {
  const error = validateAppointment(record);
  return error || add(STORES.appointments, record, "تعذّرت إضافة الموعد.");
}
export function updateAppointment(record) {
  const error = validateAppointment(record);
  return error || update(STORES.appointments, record, "تعذّر تحديث الموعد.");
}
export const deleteAppointment = (id) => remove(STORES.appointments, id, "تعذّر حذف الموعد.");

export const getLegacyRecords = () => getAll(STORES.legacyRecords);

export function getSetting(id) {
  return getById(STORES.settings, id).then((setting) => setting?.value);
}

export function deleteSetting(id) {
  if (typeof id !== "string" || !id) {
    return Promise.reject(new StorageError("تعذّر حذف الإعداد: المعرّف غير صالح."));
  }
  return remove(STORES.settings, id, "تعذّر حذف الإعداد.");
}

export function setSetting(id, value) {
  if (typeof id !== "string" || !id) {
    return Promise.reject(new StorageError("تعذّر تحديث الإعداد: المعرّف غير صالح."));
  }
  return transact([STORES.settings], "readwrite", "تعذّر حفظ الإعداد.", (transaction, setResult) => {
    const request = transaction.objectStore(STORES.settings).put({ id, value });
    request.onsuccess = () => setResult(request.result);
  });
}


/**
 * Read only the secondary-attachment index keys during startup.
 * Unlike getAll(), openKeyCursor does not deserialize stored Blob payloads.
 */
export function getSecondaryLectureAttachmentCounts() {
  return transact([STORES.secondaryAttachments], "readonly", "تعذّر تحميل أعداد الملفات الثانوية.", (transaction, setResult) => {
    const counts = Object.create(null);
    const request = transaction.objectStore(STORES.secondaryAttachments).index("lectureId").openKeyCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        setResult(counts);
        return;
      }
      const lectureId = cursor.key;
      counts[lectureId] = (counts[lectureId] || 0) + 1;
      cursor.continue();
    };
  });
}
