const STORAGE_KEY = "studyFlowTimoActivity";
const MAX_ENTRIES = 100;

export function loadAIActivity() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.filter((item) => item && typeof item.action === "string").slice(-MAX_ENTRIES) : [];
  } catch {
    return [];
  }
}

export function appendAIActivity(action, status, message = "") {
  const entries = loadAIActivity();
  entries.push({
    action: String(action || "unknown").slice(0, 60),
    status: ["completed", "failed", "cancelled", "partial"].includes(status) ? status : "failed",
    message: String(message || "").slice(0, 240),
    at: new Date().toISOString()
  });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    return false;
  }
  return true;
}
