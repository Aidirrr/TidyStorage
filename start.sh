#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-4789}"
URL="http://127.0.0.1:${PORT}"

echo "Starting TidyStage (Folder & Screenshot Review Bundler) on ${URL}..."
echo "Safe Mode: Nothing is deleted automatically. Bundled items move to your configured review folder."
echo "Press Ctrl+C to stop."

if command -v open >/dev/null 2>&1; then
  (sleep 1 && open "${URL}") &
fi

exec node "${SCRIPT_DIR}/src/backend/server.mjs"
