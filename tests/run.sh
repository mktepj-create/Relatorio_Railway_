#!/usr/bin/env bash
# Executa a suíte ponta a ponta num banco de teste limpo, com o provedor de IA de teste.
# Requer: Postgres acessível em TEST_DATABASE_URL, LibreOffice (soffice) e Poppler (pdftoppm).
set -euo pipefail
cd "$(dirname "$0")/.."
: "${TEST_DATABASE_URL:?Defina TEST_DATABASE_URL (ex.: postgres://postgres@localhost:5432/to_test)}"
PORT="${TEST_PORT:-3199}"
psql "$TEST_DATABASE_URL" -q -c "SET client_min_messages=warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null
export DATABASE_URL="$TEST_DATABASE_URL" AI_PROVIDER=mock PORT="$PORT" MOCK_LOG="$(mktemp)" NODE_ENV=test
node server/index.js > /tmp/to-test-server.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for i in $(seq 1 40); do curl -sf "http://localhost:$PORT/api/health" >/dev/null && break; sleep 0.5; done
BASE="http://localhost:$PORT" FIXTURES="${FIXTURES:-tests/fixtures}" node tests/e2e.mjs
BASE="http://localhost:$PORT" node tests/e2e-assistant.mjs
BASE="http://localhost:$PORT" FIXTURES="${FIXTURES:-tests/fixtures}" node tests/e2e-imports.mjs
BASE="http://localhost:$PORT" FIXTURES="${FIXTURES:-tests/fixtures}" node tests/e2e-consolidation.mjs
BASE="http://localhost:$PORT" node tests/e2e-forms.mjs
BASE="http://localhost:$PORT" node tests/e2e-official.mjs
# Interface em navegador real (opcional: precisa do Chrome/Chromium).
if [ -x "${CHROME_PATH:-/usr/bin/google-chrome}" ]; then BASE="http://localhost:$PORT" node tests/ui-e2e.mjs; fi
