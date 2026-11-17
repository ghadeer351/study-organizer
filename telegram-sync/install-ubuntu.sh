#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required. Install it first, then rerun this script."
  exit 1
fi

python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/pip install -r requirements.txt

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Created telegram-sync/.env. Fill in your Telegram API credentials and a strong local token."
fi

UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/studyflow-telegram-sync.service" <<EOF
[Unit]
Description=StudyFlow local Telegram synchronization
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$SCRIPT_DIR
ExecStart=$SCRIPT_DIR/.venv/bin/python $SCRIPT_DIR/service.py
Restart=on-failure
RestartSec=15

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload

echo
echo "Installation complete."
echo "1. Edit $SCRIPT_DIR/.env"
echo "2. Run .venv/bin/python service.py once in this terminal to complete Telegram login."
echo "3. Stop it with Ctrl+C after login succeeds."
echo "4. Enable automatic startup with:"
echo "   systemctl --user enable --now studyflow-telegram-sync.service"
echo "5. Check status with:"
echo "   systemctl --user status studyflow-telegram-sync.service"
