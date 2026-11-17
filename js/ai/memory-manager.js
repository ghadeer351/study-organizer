const MAX_MESSAGES = 80;
const MAX_CONTEXT_MESSAGES = 10;
const MAX_MESSAGE_LENGTH = 4000;
const STORAGE_KEY = "studyFlowTimoChat";

export function loadChatHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(saved)
      ? saved.filter((item) => item && ["user", "assistant"].includes(item.role) && typeof item.text === "string")
        .slice(-MAX_MESSAGES)
      : [];
  } catch {
    return [];
  }
}

export function saveChatHistory(history) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(-MAX_MESSAGES)));
    return true;
  } catch {
    return false;
  }
}

export function appendChatHistory(history, role, text) {
  history.push({ role, text: String(text).slice(0, MAX_MESSAGE_LENGTH), at: new Date().toISOString() });
  if (history.length > MAX_MESSAGES) history.splice(0, history.length - MAX_MESSAGES);
  saveChatHistory(history);
}

export function getConversationContext(history) {
  return history.slice(-MAX_CONTEXT_MESSAGES).map(({ role, text }) => ({
    role,
    text: String(text).slice(0, 1400)
  }));
}

export function clearChatHistory(history) {
  history.length = 0;
  saveChatHistory(history);
}
