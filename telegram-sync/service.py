from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import re
import uuid
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from telethon import TelegramClient
from telethon.errors import FloodWaitError

# The companion service is intentionally read-only. These Telethon client methods
# can mutate Telegram state or send content, so the subclass rejects them.
READ_ONLY_BLOCKED_METHODS = (
    "send_message", "send_file", "forward_messages",
    "edit_message", "delete_messages", "delete_dialog", "pin_message",
    "unpin_message", "mark_read", "send_read_acknowledge", "edit_permissions",
    "kick_participant", "invite_to_channel", "join_channel", "leave_channel",
    "create_channel", "create_group", "edit_admin", "edit_title", "edit_about",
    "edit_photo", "update_profile", "update_username", "log_out",
)
READ_ONLY_BLOCKED_RPC_REQUESTS = {
    "SendMessageRequest", "SendMediaRequest", "SendMultiMediaRequest",
    "ForwardMessagesRequest", "EditMessageRequest", "DeleteMessagesRequest",
    "DeleteHistoryRequest", "SendReactionRequest", "SendVoteRequest",
    "CreateChatRequest", "AddChatUserRequest", "DeleteChatUserRequest",
    "EditChatTitleRequest", "EditChatAdminRequest", "UpdatePinnedMessageRequest",
    "UnpinAllMessagesRequest", "InviteToChannelRequest", "JoinChannelRequest",
    "LeaveChannelRequest", "EditBannedRequest", "EditAdminRequest",
    "EditTitleRequest", "EditAboutRequest", "EditPhotoRequest",
    "DeleteChannelRequest", "CreateChannelRequest",
}


class ReadOnlyTelegramClient(TelegramClient):
    async def __call__(self, request: Any, *args: Any, **kwargs: Any) -> Any:
        requests = request if isinstance(request, (list, tuple)) else [request]
        for rpc in requests:
            rpc_name = type(rpc).__name__
            rpc_module = type(rpc).__module__
            write_prefixes = ("Send", "Forward", "Edit", "Delete", "Create", "Add", "Invite", "Join", "Leave", "Pin", "Unpin", "SetTyping", "ReadHistory", "ReadMentions", "ReadMessageContents")
            is_write_namespace = rpc_module.endswith((".messages", ".channels"))
            if rpc_name in READ_ONLY_BLOCKED_RPC_REQUESTS or (is_write_namespace and rpc_name.startswith(write_prefixes)):
                raise PermissionError("StudyFlow Telegram integration is read-only; write RPC requests are disabled.")
        return await super().__call__(request, *args, **kwargs)

    def _deny_write(self, *args: Any, **kwargs: Any) -> None:
        raise PermissionError("StudyFlow Telegram integration is read-only; Telegram write actions are disabled.")

    async def send_message(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def send_file(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def forward_messages(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def edit_message(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def delete_messages(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def delete_dialog(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def pin_message(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def unpin_message(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def mark_read(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def send_read_acknowledge(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def edit_permissions(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def kick_participant(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def invite_to_channel(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def join_channel(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def leave_channel(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def create_channel(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def create_group(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def edit_admin(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def edit_title(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def edit_about(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def edit_photo(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def update_profile(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def update_username(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)

    async def log_out(self, *args: Any, **kwargs: Any) -> None:
        self._deny_write(*args, **kwargs)



load_dotenv(Path(__file__).with_name(".env"))

BASE_DIR = Path(__file__).resolve().parent
STATE_DIR = Path(os.getenv("STATE_DIR", str(BASE_DIR / "data"))).expanduser().resolve()
DOWNLOAD_DIR = STATE_DIR / "downloads"
STATE_FILE = STATE_DIR / "state.json"
SESSION_PATH = Path(os.getenv("SESSION_PATH", str(STATE_DIR / "telegram-session"))).expanduser()
HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "8765"))
SYNC_INTERVAL = max(30, int(os.getenv("SYNC_INTERVAL_SECONDS", "60")))
MAX_DOWNLOAD_BYTES = max(1, int(os.getenv("MAX_DOWNLOAD_MB", "30"))) * 1024 * 1024
API_ID = os.getenv("TELEGRAM_API_ID", "").strip()
API_HASH = os.getenv("TELEGRAM_API_HASH", "").strip()
API_TOKEN = os.getenv("LOCAL_SYNC_TOKEN", "").strip()
CHAT_IDS = [item.strip() for item in os.getenv("TELEGRAM_CHAT_IDS", "").split(",") if item.strip()]
MAX_MESSAGES_PER_CHAT_PER_CYCLE = max(25, int(os.getenv("MAX_MESSAGES_PER_CYCLE", "150")))
selection_lock = asyncio.Lock()
ALLOWED_ORIGINS = [item.strip() for item in os.getenv("APP_ORIGINS", "").split(",") if item.strip()]

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("studyflow.telegram_sync")

client: TelegramClient | None = None
sync_task: asyncio.Task | None = None
state_lock = asyncio.Lock()
runtime: dict[str, Any] = {
    "connected": False,
    "last_sync": None,
    "last_error": None,
    "chat_status": {},
}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def read_state() -> dict[str, Any]:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    if not STATE_FILE.exists():
        return {"version": 1, "cursors": {}, "queue": []}
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        if data.get("version") != 1 or not isinstance(data.get("cursors"), dict) or not isinstance(data.get("queue"), list):
            raise ValueError("Unsupported state file format")
        return data
    except Exception as exc:
        raise RuntimeError(f"Cannot read sync state safely: {exc}") from exc


def write_state(data: dict[str, Any]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    temporary = STATE_FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(STATE_FILE)


def safe_filename(value: str) -> str:
    name = Path(value or "telegram-file").name
    name = re.sub(r"[^\w.()\- ء-ي]", "_", name, flags=re.UNICODE).strip(" .")
    return (name or "telegram-file")[:150]


def require_token(authorization: str | None = Header(default=None)) -> None:
    if not API_TOKEN:
        raise HTTPException(status_code=503, detail="Local service token is not configured.")
    supplied = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not hmac.compare_digest(supplied, API_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")


async def initialise_cursors() -> None:
    assert client is not None
    state = read_state()
    changed = False
    configured = state.get("selected_chats")
    if isinstance(configured, list):
        CHAT_IDS[:] = [str(item) for item in configured if str(item).lstrip("-").isdigit()]
    else:
        state["selected_chats"] = list(CHAT_IDS)
        write_state(state)
    # One-time migration: older development builds used a latest-message
    # baseline. Reset selected cursors once so the required full-history scan
    # happens, while the queue identity check below prevents re-queueing items.
    if state.get("history_scan_version") != 2:
        for raw_chat_id in CHAT_IDS:
            state["cursors"][str(raw_chat_id)] = 0
        state["history_scan_version"] = 2
        changed = True

    for raw_chat_id in CHAT_IDS:
        key = str(raw_chat_id)
        if key in state["cursors"]:
            continue
        try:
            # Start at zero so the first sync imports the full accessible message history.
            # The cursor is advanced only after each message has been safely queued.
            state["cursors"][key] = 0
            runtime["chat_status"][key] = {
                "baseline_message_id": 0,
                "status": "initial_history_pending",
                "last_checked": utc_now(),
            }
            changed = True
            logger.info("Full initial history sync enabled for chat %s.", key)
        except Exception as exc:
            runtime["chat_status"][key] = {"status": "error", "error": str(exc)}
            runtime["last_error"] = f"Chat {key}: {exc}"
    if changed:
        write_state(state)


async def scan_chat(raw_chat_id: str) -> None:
    assert client is not None
    chat_id = int(raw_chat_id)
    key = str(raw_chat_id)
    state = read_state()
    if key not in state["cursors"]:
        latest = await client.get_messages(chat_id, limit=1)
        state["cursors"][key] = latest[0].id if latest else 0
        write_state(state)
        return

    cursor = int(state["cursors"][key])
    queued_message_keys = {
        (str(item.get("chat_id")), str(item.get("message_id")))
        for item in state["queue"]
    }
    added = 0
    scanned = 0
    try:
        chat_entity = await client.get_entity(chat_id)
        chat_title = str(getattr(chat_entity, "title", "") or getattr(chat_entity, "username", "") or chat_id)[:160]
    except Exception:
        chat_title = str(chat_id)
    async for message in client.iter_messages(chat_id, min_id=cursor, reverse=True):
        if scanned >= MAX_MESSAGES_PER_CHAT_PER_CYCLE:
            break
        scanned += 1
        # A one-time history migration can revisit messages already present in
        # the local queue. Preserve their existing status and never duplicate them.
        already_queued = (key, str(message.id)) in queued_message_keys
        if already_queued:
            async with state_lock:
                latest_state = read_state()
                latest_state["cursors"][key] = message.id
                write_state(latest_state)
            continue
        # Persist each cursor advance together with its queue item. A restart cannot silently skip it.
        entry_id = str(uuid.uuid4())
        attachment = None
        if message.media:
            try:
                original_name = safe_filename(getattr(message.file, "name", None) or "")
                if not original_name or Path(original_name).suffix.lower() not in {".pdf", ".txt", ".md", ".csv", ".json", ".xml"}:
                    attachment = {"status": "unsupported", "name": original_name or "ملف غير مسمى"}
                else:
                    size = int(getattr(message.file, "size", 0) or 0)
                    if size and size > MAX_DOWNLOAD_BYTES:
                        attachment = {"status": "too_large", "size": size}
                    else:
                        target = DOWNLOAD_DIR / f"{entry_id}_{original_name}"
                        downloaded = await message.download_media(file=str(target))
                        if downloaded:
                            downloaded_path = Path(downloaded).resolve()
                            actual_size = downloaded_path.stat().st_size
                            if actual_size > MAX_DOWNLOAD_BYTES:
                                downloaded_path.unlink(missing_ok=True)
                                attachment = {"status": "too_large", "size": actual_size}
                            else:
                                attachment = {
                                    "status": "downloaded",
                                    "name": original_name,
                                    "path": str(downloaded_path),
                                    "size": actual_size,
                                }
                        else:
                            attachment = {"status": "unavailable"}
            except Exception as exc:
                attachment = {"status": "download_error", "error": str(exc)[:300]}

        message_text = message.message or ""
        attachment_name = attachment.get("name", "") if attachment else ""
        lecture_clue = re.search(
            r"محاضرة|محاضره|درس|lecture|pdf|ملف|مرفق|نظري|عملي|lab|slides|سلايدات",
            f"{message_text} {attachment_name}",
            flags=re.IGNORECASE,
        )
        has_supported_document = bool(attachment and attachment.get("status") in {"downloaded", "too_large", "download_error"})
        reply_to_id = getattr(getattr(message, "reply_to", None), "reply_to_msg_id", None)
        has_reply_context = bool(reply_to_id)
        reply_to_text = ""
        if reply_to_id:
            try:
                replied_message = await client.get_messages(chat_id, ids=reply_to_id)
                reply_to_text = (replied_message.message or "")[:4000] if replied_message else ""
            except Exception:
                reply_to_text = ""
        if not (has_supported_document or lecture_clue or has_reply_context):
            async with state_lock:
                state = read_state()
                state["cursors"][key] = message.id
                write_state(state)
            continue

        async with state_lock:
            state = read_state()
            state["queue"].append({
                "id": entry_id,
                "chat_id": key,
                "chat_title": chat_title,
                "message_id": message.id,
                "reply_to_message_id": reply_to_id,
                "reply_to_text": reply_to_text,
                "grouped_id": str(message.grouped_id) if getattr(message, "grouped_id", None) else None,
                "date": message.date.astimezone(timezone.utc).isoformat() if message.date else None,
                "sender_id": str(message.sender_id) if message.sender_id else None,
                "text": message_text[:12000],
                "attachment": attachment,
                "status": "pending",
                "received_at": utc_now(),
            })
            state["cursors"][key] = message.id
            write_state(state)
        queued_message_keys.add((key, str(message.id)))
        added += 1

    runtime["chat_status"][key] = {
        "status": "connected",
        "last_checked": utc_now(),
        "new_messages": added,
        "scanned_messages": scanned,
        "cursor": read_state()["cursors"].get(key, cursor),
    }


async def sync_loop() -> None:
    while True:
        try:
            if client and client.is_connected():
                for chat_id in tuple(CHAT_IDS):
                    try:
                        await scan_chat(chat_id)
                    except FloodWaitError as exc:
                        runtime["last_error"] = f"Telegram rate limit: wait {exc.seconds}s"
                        await asyncio.sleep(min(exc.seconds, 300))
                    except Exception as exc:
                        runtime["chat_status"][str(chat_id)] = {"status": "error", "error": str(exc)[:300]}
                        runtime["last_error"] = f"Chat {chat_id}: {exc}"
                runtime["last_sync"] = utc_now()
                if not any(item.get("status") == "error" for item in runtime["chat_status"].values()):
                    runtime["last_error"] = None
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            runtime["last_error"] = str(exc)[:500]
            logger.exception("Sync cycle failed")
        await asyncio.sleep(SYNC_INTERVAL)


@asynccontextmanager
async def lifespan(_: FastAPI):
    global client, sync_task
    if HOST not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("Security check failed: the Telegram sync service must bind to loopback only.")
    if not API_ID.isdigit() or not API_HASH or not API_TOKEN:
        logger.warning("Configure TELEGRAM_API_ID, TELEGRAM_API_HASH, and LOCAL_SYNC_TOKEN in telegram-sync/.env.")
    else:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        client = ReadOnlyTelegramClient(str(SESSION_PATH), int(API_ID), API_HASH)
        await client.start()
        runtime["connected"] = await client.is_user_authorized()
        if runtime["connected"]:
            await initialise_cursors()
            sync_task = asyncio.create_task(sync_loop())
    yield
    if sync_task:
        sync_task.cancel()
        with suppress(asyncio.CancelledError):
            await sync_task
    if client:
        await client.disconnect()


app = FastAPI(title="StudyFlow Local Telegram Sync", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.get("/health")
async def health():
    return {"ok": True, "service": "studyflow-telegram-sync"}


@app.get("/api/status", dependencies=[Depends(require_token)])
async def status():
    state = read_state()
    return {
        **runtime,
        "configured_chats": len(CHAT_IDS),
        "pending_items": sum(1 for item in state["queue"] if item.get("status") == "pending"),
        "needs_review_items": sum(1 for item in state["queue"] if item.get("status") == "needs_review"),
        "sync_interval_seconds": SYNC_INTERVAL,
        "max_messages_per_chat_per_cycle": MAX_MESSAGES_PER_CHAT_PER_CYCLE,
        "selected_chats": list(CHAT_IDS),
    }


@app.get("/api/chats", dependencies=[Depends(require_token)])
async def list_available_chats():
    if client is None or not client.is_connected() or not runtime.get("connected"):
        raise HTTPException(status_code=503, detail="Telegram account is not connected.")
    try:
        dialogs = await client.get_dialogs(limit=500)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not list Telegram chats: {str(exc)[:200]}") from exc
    selected = set(CHAT_IDS)
    chats = []
    for dialog in dialogs:
        entity = dialog.entity
        if not (getattr(dialog, "is_group", False) or getattr(dialog, "is_channel", False)):
            continue
        chat_id = str(getattr(dialog, "id", getattr(entity, "id", "")))
        if not chat_id:
            continue
        chats.append({
            "id": chat_id,
            "title": str(getattr(entity, "title", "") or chat_id)[:160],
            "kind": "channel" if getattr(dialog, "is_channel", False) and not getattr(dialog, "is_group", False) else "group",
            "selected": chat_id in selected,
        })
    return {"chats": chats, "selected_ids": list(CHAT_IDS)}


@app.post("/api/chats/selection", dependencies=[Depends(require_token)])
async def save_chat_selection(payload: dict[str, Any]):
    requested = payload.get("chat_ids")
    if not isinstance(requested, list) or len(requested) > 100:
        raise HTTPException(status_code=400, detail="chat_ids must be a list containing at most 100 group IDs.")
    selected = []
    for item in requested:
        value = str(item)
        if not value.lstrip("-").isdigit():
            raise HTTPException(status_code=400, detail="Invalid Telegram chat ID.")
        if value not in selected:
            selected.append(value)
    if client is None or not client.is_connected() or not runtime.get("connected"):
        raise HTTPException(status_code=503, detail="Telegram account is not connected.")
    try:
        dialogs = await client.get_dialogs(limit=500)
        available = {
            str(getattr(dialog, "id", getattr(dialog.entity, "id", "")))
            for dialog in dialogs
            if getattr(dialog, "is_group", False) or getattr(dialog, "is_channel", False)
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not validate selected groups: {str(exc)[:200]}") from exc
    invalid = [item for item in selected if item not in available]
    if invalid:
        raise HTTPException(status_code=400, detail="One or more selected IDs are not accessible groups/channels.")
    async with selection_lock:
        async with state_lock:
            state = read_state()
            state["selected_chats"] = selected
            for chat_id in selected:
                state["cursors"].setdefault(chat_id, 0)
            write_state(state)
            CHAT_IDS[:] = selected
    for chat_id in selected:
        runtime["chat_status"].setdefault(chat_id, {
            "status": "initial_history_pending",
            "baseline_message_id": 0,
            "last_checked": utc_now(),
        })
    return {"ok": True, "selected_ids": selected, "selected_count": len(selected)}


@app.get("/api/queue", dependencies=[Depends(require_token)])
async def get_queue():
    state = read_state()
    return {"items": [item for item in state["queue"] if item.get("status") == "pending"][:100]}


@app.get("/api/review", dependencies=[Depends(require_token)])
async def get_review_queue():
    state = read_state()
    return {"items": [item for item in state["queue"] if item.get("status") == "needs_review"][:200]}


@app.post("/api/queue/{item_id}/review", dependencies=[Depends(require_token)])
async def mark_item_for_review(item_id: str, payload: dict[str, Any]):
    reason = str(payload.get("reason") or "يحتاج إلى مراجعة يدوية.")[:500]
    async with state_lock:
        state = read_state()
        item = next((entry for entry in state["queue"] if entry.get("id") == item_id), None)
        if not item:
            raise HTTPException(status_code=404, detail="Queue item not found.")
        item["status"] = "needs_review"
        item["review_reason"] = reason
        item["reviewed_at"] = utc_now()
        write_state(state)
    return {"ok": True, "id": item_id}


@app.get("/api/queue/{item_id}/file", dependencies=[Depends(require_token)])
async def get_queue_file(item_id: str):
    state = read_state()
    item = next((entry for entry in state["queue"] if entry.get("id") == item_id), None)
    attachment = item.get("attachment") if item else None
    if not attachment or attachment.get("status") != "downloaded":
        raise HTTPException(status_code=404, detail="No downloaded attachment for this message.")
    path = Path(attachment["path"]).resolve()
    if DOWNLOAD_DIR.resolve() not in path.parents or not path.is_file():
        raise HTTPException(status_code=404, detail="Attachment file not found.")
    return FileResponse(path, filename=attachment.get("name", path.name))


@app.post("/api/queue/{item_id}/ack", dependencies=[Depends(require_token)])
async def acknowledge_item(item_id: str):
    async with state_lock:
        state = read_state()
        item = next((entry for entry in state["queue"] if entry.get("id") == item_id), None)
        if not item:
            raise HTTPException(status_code=404, detail="Queue item not found.")
        item["status"] = "processed"
        item["processed_at"] = utc_now()
        attachment = item.get("attachment") or {}
        stored_path = attachment.get("path")
        if stored_path:
            candidate = Path(stored_path).resolve()
            if DOWNLOAD_DIR.resolve() in candidate.parents and candidate.is_file():
                candidate.unlink(missing_ok=True)
            item["attachment"] = {
                "status": "processed",
                "name": attachment.get("name", ""),
                "size": attachment.get("size", 0),
            }
        write_state(state)
    return {"ok": True, "id": item_id}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
