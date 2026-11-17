import { openDatabase, getLectureAttachments, getSubjectCourseAttachments } from "../storage.js";

function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return "غير معروف";
  if (value < 1024) return `${value} بايت`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} كيلوبايت`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(2)} ميغابايت`;
  return `${(value / 1024 ** 3).toFixed(2)} غيغابايت`;
}

export async function getStorageReport() {
  const [db, lectureFiles, courseFiles, estimate] = await Promise.all([
    openDatabase(),
    getLectureAttachments(),
    getSubjectCourseAttachments(),
    navigator.storage?.estimate?.().catch(() => null) || Promise.resolve(null)
  ]);
  const contentRecords = await new Promise((resolve, reject) => {
    const transaction = db.transaction(["lectureContents"], "readonly");
    const request = transaction.objectStore("lectureContents").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const extractedTextBytes = contentRecords.reduce((sum, item) => sum + (Number(item.characterCount || item.text?.length) || 0) * 2, 0);
  const files = [
    ...lectureFiles.map((file) => ({ ...file, category: "مرفق محاضرة" })),
    ...courseFiles.map((file) => ({ ...file, category: "ملف دورة" }))
  ];
  const fileBytes = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  const byNameAndSize = new Map();
  for (const file of files) {
    const key = `${file.fileName}\u0000${file.size}`;
    byNameAndSize.set(key, (byNameAndSize.get(key) || 0) + 1);
  }
  const duplicateCandidates = [...byNameAndSize.entries()].filter(([, count]) => count > 1).length;
  const largestFiles = [...files].sort((a, b) => (b.size || 0) - (a.size || 0)).slice(0, 8);
  const usage = Number(estimate?.usage) || 0;
  const quota = Number(estimate?.quota) || 0;
  return {
    databaseName: db.name,
    databaseVersion: db.version,
    filesCount: files.length,
    extractedDocuments: contentRecords.length,
    extractedTextBytes,
    extractedTextLabel: formatBytes(extractedTextBytes),
    fileBytes,
    fileBytesLabel: formatBytes(fileBytes),
    browserUsage: usage,
    browserQuota: quota,
    browserUsageLabel: formatBytes(usage),
    browserQuotaLabel: formatBytes(quota),
    usagePercent: quota ? Math.min(100, Math.round(usage / quota * 100)) : null,
    duplicateCandidates,
    largestFiles,
    persistent: navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => false) : false
  };
}

export { formatBytes };
