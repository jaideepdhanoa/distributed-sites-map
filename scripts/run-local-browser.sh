#!/usr/bin/env bash
# Start a local build with disposable sign-in for the desktop and phone projects.
set -euo pipefail
export E2E_USERNAME=fixture-reviewer
E2E_PASSWORD=$(node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))")
export E2E_PASSWORD E2E_BASE_URL=http://127.0.0.1:3456
unset VERCEL_AUTOMATION_BYPASS_SECRET MAP_DEPLOYED_PREVIEW MAP_PRODUCTION_CHECK E2E_EXPECTED_SHA
node scripts/write-e2e-env.mjs
npm run build
node_modules/.bin/next start -H 127.0.0.1 -p 3456 > "${RUNNER_TEMP:-/tmp}/fixture-browser-server.log" 2>&1 &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for ((i = 0; i < 40; i++)); do
  if curl -fsS -o /dev/null "$E2E_BASE_URL/login"; then break; fi
  kill -0 "$server_pid"
  sleep 1
done
curl -fsS -o /dev/null "$E2E_BASE_URL/login"
node_modules/.bin/playwright test "$@"
