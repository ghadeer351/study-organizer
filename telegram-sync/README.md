# StudyFlow Local Telegram Sync

This companion service is designed to run only on the user's laptop. It does not expose a public backend and refuses to bind to a non-loopback address.

## What this phase does

- Signs in to the user's Telegram account through Telethon (the first run may ask for the phone number, login code, and 2FA password in the terminal).
- Watches only numeric chat IDs explicitly listed in the local `.env` file.
- On the first activation, starts each configured group's cursor at message ID `0` and scans the full message history that the Telegram account can access, oldest to newest. This allows Timo to discover older lectures missing from StudyFlow.
- After the initial backfill, the saved per-group cursor means later runs process only messages newer than the last successfully queued message.
- Checks for newer messages every 60 seconds (configurable) after the initial history backfill has been queued.
- Downloads new message attachments up to the configured size limit.
- Stores a durable local queue and per-group cursors in `telegram-sync/data/state.json`.
- Exposes a token-protected loopback HTTP API consumed by the StudyFlow browser app.
- When StudyFlow is open and its local token is saved in Settings, the browser checks up to 8 queued messages per minute.
- Gemini classifies each candidate against the user's actual StudyFlow subjects, enabled sections, and existing lectures through the existing Cloudflare Worker (no Gemini key is stored locally or in the browser).
- Confident matches (confidence >= 0.82) are added to the selected subject/section. The lecture's StudyFlow title is generated from the total existing lecture count in that subject; the detected Telegram lecture name is saved in the lecture notes.
- Existing messages are protected by Telegram message identity; file duplicates are checked by SHA-256 where supported.
- Uncertain items are moved to a local review queue rather than added automatically.

## Current limitations

- The browser-side importer runs only while StudyFlow is open. The Python service can collect messages while the browser is closed, but it cannot write directly into the browser's IndexedDB; queued messages are imported when StudyFlow opens again.
- The browser processes at most 8 messages per minute to avoid overwhelming the existing Gemini Worker and to keep the laptop responsive.
- Automatic text extraction currently supports PDF, TXT, Markdown, CSV, JSON, and XML. Scanned PDFs require OCR; Word/PowerPoint and image attachments are routed to review rather than imported automatically.
- Messages with low classification confidence, disabled sections, unsupported files, or unclear subjects are held in the local review queue.
- The first run can queue the entire accessible history of each selected group, so a large group may take substantial time and disk space.
- This integration has passed automated syntax and repository tests, but it has not yet been authenticated against the user's Telegram account or tested with the user's live IndexedDB data.

## Install on Ubuntu

From the repository root, run the installer (it creates a Python virtual environment and a systemd user-service unit):

```bash
cd telegram-sync
chmod +x install-ubuntu.sh
./install-ubuntu.sh
```

Then edit `.env` and complete the first Telegram login manually as described below. After a successful login, enable automatic startup with `systemctl --user enable --now studyflow-telegram-sync.service`.

For manual installation instead, from the repository root:

```bash
cd telegram-sync
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements.txt
cp .env.example .env
```

Edit `.env` and set:

- `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from the official Telegram developer page.
- `TELEGRAM_CHAT_IDS` to the numeric IDs of the groups to watch.
- `LOCAL_SYNC_TOKEN` to a long random secret.
- `APP_ORIGINS` to the exact StudyFlow website origin (origin only, no path), for example `https://ghadeer351.github.io`.

Then run:

```bash
python service.py
```

On first launch, Telethon authenticates the account in the terminal. Complete that login yourself. The local session file is stored under `telegram-sync/data/` and grants access to the Telegram account: never upload it, share it, or commit it to GitHub.

## Connect StudyFlow

1. Start the local Python service and confirm Telegram is connected.
2. Open StudyFlow in the browser and go to **Settings → مزامنة مجموعات تيليجرام**.
3. Paste the same `LOCAL_SYNC_TOKEN` value from `.env` and save it. The token is stored in this browser's IndexedDB settings.
4. Press **مزامنة الآن** once. Thereafter, while StudyFlow remains open, it checks the local queue every minute and imports up to 8 items per pass.

## Local API

- `GET http://127.0.0.1:8765/health` — basic health check.
- `GET /api/status` — authenticated service and queue status.
- `GET /api/queue` — authenticated pending messages.
- `GET /api/review` — items held for manual review.
- `GET /api/queue/{id}/file` — download a queued attachment.
- `POST /api/queue/{id}/ack` — mark an item processed after StudyFlow has safely imported it.
- `POST /api/queue/{id}/review` — move an uncertain item to the review queue.

Authenticated endpoints require `Authorization: Bearer <LOCAL_SYNC_TOKEN>`.

## Safety

- The service binds only to `127.0.0.1` / loopback.
- Never commit `.env`, the Telegram session, downloaded files, or `data/state.json`.
- Do not share Telegram login codes, 2FA passwords, session files, or the local API token.
- Use only groups and messages you are authorized to access.
- The queue is local and may contain private group messages and attachments; protect the laptop account.
