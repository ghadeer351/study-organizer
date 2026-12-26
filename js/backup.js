const BACKUP_FORMAT = "studyflow-database-backup";
const BACKUP_FORMAT_VERSION = 1;
const STORE_NAMES_BY_VERSION = {
  8: [
    "subjects",
    "lectures",
    "grades",
    "attachments",
    "subjectCourseAttachments",
    "subjectCourseFiles",
    "settings",
    "legacyRecords",
    "appointments"
  ],
  9: [
    "subjects",
    "lectures",
    "grades",
    "attachments",
    "subjectCourseAttachments",
    "subjectCourseFiles",
    "settings",
    "legacyRecords",
    "appointments",
    "lectureContents"
  ],
  10: [
    "subjects", "lectures", "grades", "attachments", "subjectCourseAttachments",
    "subjectCourseFiles", "settings", "legacyRecords", "appointments",
    "lectureContents", "secondaryAttachments"
  ],
  11: [
    "subjects", "lectures", "grades", "attachments", "subjectCourseAttachments",
    "subjectCourseFiles", "settings", "legacyRecords", "appointments",
    "lectureContents", "secondaryAttachments"
  ]
};

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof value !== "string") throw new Error("بيانات الملف الثنائي في النسخة الاحتياطية غير صالحة.");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encodeValue(value) {
  if (value && typeof value === "object"
    && ["file", "directory"].includes(value.kind)
    && typeof value.name === "string"
    && typeof value.queryPermission === "function") {
    return {
      __studyFlowBackupType: "FileSystemHandle",
      kind: value.kind,
      name: value.name
    };
  }
  if (value instanceof Blob) {
    const isFile = typeof File !== "undefined" && value instanceof File;
    return {
      __studyFlowBackupType: isFile ? "File" : "Blob",
      name: isFile ? value.name : undefined,
      lastModified: isFile ? value.lastModified : undefined,
      mimeType: value.type || "application/octet-stream",
      data: bytesToBase64(new Uint8Array(await value.arrayBuffer()))
    };
  }
  if (value instanceof Date) {
    return { __studyFlowBackupType: "Date", value: value.toISOString() };
  }
  if (Array.isArray(value)) {
    const encoded = [];
    for (const item of value) encoded.push(await encodeValue(item));
    return encoded;
  }
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("تحتوي قاعدة البيانات على نوع بيانات لا يمكن تضمينه بأمان في النسخة الاحتياطية.");
    }
    const encoded = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new Error("تحتوي قاعدة البيانات على حقل غير مدعوم في النسخة الاحتياطية.");
      }
      encoded[key] = await encodeValue(item);
    }
    return encoded;
  }
  return value;
}

function decodeValue(value) {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (!value || typeof value !== "object") return value;

  if (value.__studyFlowBackupType === "Blob" || value.__studyFlowBackupType === "File") {
    const bytes = base64ToBytes(value.data);
    const type = typeof value.mimeType === "string" ? value.mimeType : "application/octet-stream";
    if (value.__studyFlowBackupType === "File" && typeof File !== "undefined") {
      return new File([bytes], String(value.name || "attachment"), {
        type,
        lastModified: Number(value.lastModified) || Date.now()
      });
    }
    return new Blob([bytes], { type });
  }
  if (value.__studyFlowBackupType === "FileSystemHandle") return null;
  if (value.__studyFlowBackupType === "Date") {
    const date = new Date(value.value);
    if (Number.isNaN(date.getTime())) throw new Error("يوجد تاريخ غير صالح داخل النسخة الاحتياطية.");
    return date;
  }

  const decoded = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error("ملف النسخة الاحتياطية يحتوي على حقول غير آمنة.");
    }
    decoded[key] = decodeValue(item);
  }
  return decoded;
}

function transactionFinished(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("تم إلغاء عملية قاعدة البيانات."));
    transaction.onerror = () => reject(transaction.error || new Error("حدث خطأ أثناء تنفيذ عملية قاعدة البيانات."));
  });
}

export async function createDatabaseBackup() {
  const { openDatabase } = await import("./storage.js");
  const db = await openDatabase();
  const storeNames = [...db.objectStoreNames];
  if (!storeNames.length) throw new Error("لم يتم العثور على مخازن بيانات لإنشاء نسخة احتياطية.");

  const transaction = db.transaction(storeNames, "readonly");
  const finished = transactionFinished(transaction);
  const requests = storeNames.map((name) => new Promise((resolve, reject) => {
    const request = transaction.objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("تعذّر قراءة أحد أقسام قاعدة البيانات."));
  }));
  const records = await Promise.all(requests);
  await finished;

  const stores = {};
  for (let index = 0; index < storeNames.length; index += 1) {
    stores[storeNames[index]] = await encodeValue(records[index]);
  }

  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    databaseName: db.name,
    databaseVersion: db.version,
    exportedAt: new Date().toISOString(),
    stores
  };
}

export async function restoreDatabaseBackup(backup) {
  const { openDatabase } = await import("./storage.js");
  const db = await openDatabase();

  if (!backup || backup.format !== BACKUP_FORMAT || backup.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error("هذا الملف ليس نسخة احتياطية صالحة من StudyFlow أو أن تنسيقه غير مدعوم.");
  }
  if (backup.databaseName !== db.name) {
    throw new Error("هذه النسخة الاحتياطية لا تخص قاعدة بيانات StudyFlow الحالية.");
  }
  if (!Number.isInteger(backup.databaseVersion) || backup.databaseVersion > db.version
    || !STORE_NAMES_BY_VERSION[backup.databaseVersion]) {
    throw new Error("إصدار قاعدة البيانات داخل النسخة الاحتياطية غير متوافق مع هذا التطبيق.");
  }
  if (!backup.stores || typeof backup.stores !== "object" || Array.isArray(backup.stores)) {
    throw new Error("ملف النسخة الاحتياطية لا يحتوي على بيانات قاعدة البيانات بشكل صحيح.");
  }

  const currentStoreNames = [...db.objectStoreNames];
  const backupStoreNames = Object.keys(backup.stores);
  const supportedStoreNames = new Set(currentStoreNames);
  const requiredStoreNames = ["subjects", "lectures", "attachments"];

  // Older backups may not contain stores introduced by newer app versions.
  // Restore only stores present in the backup; leave newer local stores untouched.
  if (!backupStoreNames.length
    || backupStoreNames.some((name) => !supportedStoreNames.has(name))
    || requiredStoreNames.some((name) => !backupStoreNames.includes(name))) {
    throw new Error("النسخة الاحتياطية لا تحتوي على الأقسام الأساسية المطلوبة أو تحتوي على أقسام غير مدعومة.");
  }

  const decodedStores = {};
  let restoredRecords = 0;
  for (const name of backupStoreNames) {
    if (!Array.isArray(backup.stores[name])) {
      throw new Error("أحد أقسام النسخة الاحتياطية ليس بتنسيق صحيح.");
    }
    decodedStores[name] = decodeValue(backup.stores[name]);
    if (!decodedStores[name].every((record) => record && typeof record === "object" && !Array.isArray(record))) {
      throw new Error("تحتوي النسخة الاحتياطية على سجل غير صالح.");
    }
    restoredRecords += decodedStores[name].length;
  }

  const transaction = db.transaction(backupStoreNames, "readwrite");
  const finished = transactionFinished(transaction);
  // Clear only stores supplied by the backup. This preserves newer stores
  // that did not exist when the backup was created.
  for (const name of backupStoreNames) transaction.objectStore(name).clear();
  for (const name of backupStoreNames) {
    const store = transaction.objectStore(name);
    for (const record of decodedStores[name]) store.add(record);
  }
  await finished;

  return { restoredStores: backupStoreNames.length, restoredRecords };
}
