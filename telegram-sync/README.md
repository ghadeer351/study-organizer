# StudyFlow Local Telegram Sync (Phase 1)

This companion service is designed to run only on the user's laptop. It does not expose a public backend and refuses to bind to a non-loopback address.

## What this phase does

- Signs in to the user's Telegram account through Telethon (the first run may ask for the phone number, login code, and 2FA password in the terminal).
- Watches only numeric chat IDs explicitly listed in the local `.env` file.
- On the first activation, starts each configured group's cursor at message ID `0` and scans the full message history that the Telegram account can access, oldest to newest. This allows Timo to discover older lectures missing from StudyFlow.
- After the initial backfill, the saved per-group cursor means later runs process only messages newer than the last successfully queued message.
- Checks for newer messages every 60 seconds (configurable) after the initial history backfill has been queued.
- Downloads new message attachments up to the configured size limit.
- Stores a durable local queue and per-group cursors in `telegram-sync/data/state.json`.
- Exposes a token-protected loopback HTTP API for the future StudyFlow browser integration.

## Important current limitation

This is the local Telegram collection foundation only. The first run can queue the entire accessible history of each selected group, so a large or busy group may take time and local disk space to process. It does not yet classify messages with Gemini or write lectures into StudyFlow. Those are the next integration phase: classify queue items against the live subject/section list, then let the open StudyFlow page import validated results into its existing IndexedDB database. Until that integration is added, collected items remain in the local queue.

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
- `APP_ORIGINS` to the exact StudyFlow website origin when browser integration is enabled.

Then run:

```bash
python service.py
```

On first launch, Telethon authenticates the account in the terminal. Complete that login yourself. The local session file is stored under `telegram-sync/data/` and grants access to the Telegram account: never upload it, share it, or commit it to GitHub.

## Local API

- `GET http://127.0.0.1:8765/health` — basic health check.
- `GET /api/status` — authenticated service and sync status.
- `GET /api/queue` — authenticated pending messages.
- `GET /api/queue/{id}/file` — download a queued attachment.
- `POST /api/queue/{id}/ack` — mark an item processed after StudyFlow has safely imported it.

Authenticated endpoints require `Authorization: Bearer <LOCAL_SYNC_TOKEN>`.

## Safety

- The service binds only to `127.0.0.1` / loopback.
- Never commit `.env`, the Telegram session, downloaded files, or `data/state.json`.
- Do not share Telegram login codes, 2FA passwords, session files, or the local API token.
- Use only groups and messages you are authorized to access.
- The queue is local and may contain private group messages and attachments; protect the laptop account.
