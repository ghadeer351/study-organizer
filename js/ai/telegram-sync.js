const LOCAL_API = "http://127.0.0.1:8765";

async function request(path, token, options = {}) {
  const response = await fetch(`${LOCAL_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    },
    signal: options.signal
  });
  let data;
  try { data = await response.json(); }
  catch { throw new Error("استجابة خدمة مزامنة تيليجرام غير مفهومة."); }
  if (!response.ok) throw new Error(data.detail || `تعذّر الاتصال بخدمة المزامنة (HTTP ${response.status}).`);
  return data;
}

export async function getTelegramSyncStatus(token) {
  return request("/api/status", token);
}

export async function getTelegramChats(token) {
  return request("/api/chats", token);
}

export async function saveTelegramChatSelection(chatIds, token) {
  return request("/api/chats/selection", token, {
    method: "POST",
    body: JSON.stringify({ chat_ids: [...new Set(chatIds.map(String))] })
  });
}

export async function getTelegramQueue(token) {
  return request("/api/queue", token);
}

export async function getTelegramReviewQueue(token) {
  return request("/api/review", token);
}

export async function downloadTelegramAttachment(itemId, token) {
  const response = await fetch(`${LOCAL_API}/api/queue/${encodeURIComponent(itemId)}/file`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) {
    let detail = "تعذّر تنزيل مرفق تيليجرام.";
    try { detail = (await response.json()).detail || detail; } catch {}
    throw new Error(detail);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const fileName = encoded ? decodeURIComponent(encoded) : plain || "telegram-attachment";
  return new File([blob], fileName, { type: blob.type || "application/octet-stream", lastModified: Date.now() });
}

export async function acknowledgeTelegramItem(itemId, token) {
  return request(`/api/queue/${encodeURIComponent(itemId)}/ack`, token, { method: "POST" });
}

export async function markTelegramItemForReview(itemId, reason, token) {
  return request(`/api/queue/${encodeURIComponent(itemId)}/review`, token, {
    method: "POST",
    body: JSON.stringify({ reason: String(reason || "يحتاج إلى مراجعة يدوية.").slice(0, 500) })
  });
}
