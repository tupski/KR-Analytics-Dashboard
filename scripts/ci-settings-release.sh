#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d "$RUNNER_TEMP/kr.XXXXXX")
export KR_RELEASE_DIR="$dir"
KR_DEPLOY_TOKEN=$(openssl rand -hex 32)
export KR_DEPLOY_TOKEN
base=$(git -C baseline rev-parse HEAD)
next=$(git -C candidate rev-parse HEAD)
pair() {
  local tree=$1 sha=$2
  for service in dashboard worker; do
    docker tag "kr-$service:$tree" "kr-$service:$sha"
  done
  printf '{"revision":"%s","schema":"fixture","dashboard":"%s","sync-worker":"%s"}' "$sha" \
    "$(docker image inspect -f '{{.Id}}' "kr-dashboard:$tree")" \
    "$(docker image inspect -f '{{.Id}}' "kr-worker:$tree")"
}
# #3 has no action buttons. Exercise two distinct revisions of the PR UI,
# with the real PR image as the update target and a local fixture as its predecessor.
base=$(printf 'isolated-predecessor-%s' "$next" | git hash-object --stdin)
for service in dashboard worker; do
  docker build --network none --pull=false -t "kr-$service:fixture" - <<EOF
FROM kr-$service:candidate
LABEL org.opencontainers.image.revision=$base
ENV KR_BUILD_SHA=$base
EOF
done
pair fixture "$base" > "$dir/state.json.tmp"
printf '{"status":"idle","current":%s}' "$(cat "$dir/state.json.tmp")" > "$dir/state.json"
pair candidate "$next" > "$dir/candidate.json"
export KR_WEB_IMAGE="kr-dashboard:$base" KR_WORKER_IMAGE="kr-worker:$base"
export COMPOSE_PROJECT_NAME="krtest$GITHUB_RUN_ID"
network="${COMPOSE_PROJECT_NAME}_default"
docker pull postgres:16-alpine
docker pull mcr.microsoft.com/playwright:v1.51.1-noble
npm install --prefix "$dir/browser" --ignore-scripts --no-audit --no-fund playwright-core@1.51.1
cp candidate/scripts/fixtures/buttons.mjs "$dir/browser/"
cp candidate/scripts/fixtures/source.mjs "$dir/"
cat > "$dir/compose.yml" <<'YAML'
networks:
  default:
    internal: true
services:
  pg:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: disposable
  fixture:
    image: kr-worker:candidate
    volumes:
      - ./source.mjs:/tmp/source.mjs:ro
    command: ["node", "/tmp/source.mjs"]
  dashboard:
    image: ${KR_WEB_IMAGE}
    environment:
      HOSTNAME: 0.0.0.0
      KR_DEPLOY_AGENT: http://agent:9173
      KR_DEPLOY_TOKEN: ${KR_DEPLOY_TOKEN}
      NEXT_PUBLIC_SUPABASE_URL: http://fixture:8080
      NEXT_PUBLIC_SUPABASE_ANON_KEY: dummy
      SUPABASE_SERVICE_ROLE_KEY: dummy
      ANALYTICS_DATABASE_URL: postgresql://postgres:disposable@pg:5432/postgres
    extra_hosts:
      - "agent:${KR_AGENT_BIND:-127.0.0.1}"
    command: ["node", "server.js"]
  sync-worker:
    image: ${KR_WORKER_IMAGE}
    environment:
      LOCAL_DB_HOST: pg
      LOCAL_DB_USER: postgres
      LOCAL_DB_PASSWORD: disposable
      LOCAL_DB_NAME: postgres
      SUPABASE_URL: http://fixture:8080
      SUPABASE_SERVICE_ROLE_KEY: dummy
      SYNC_BATCH_SIZE: "2"
      SYNC_INTERVAL_MS: "5000"
    command: ["node", "dist/index.js"]
YAML
compose=(docker compose -f "$dir/compose.yml")
cleanup() {
  local code=$?
  if [[ $code -ne 0 ]]; then
    # A failure without container/agent logs is undiagnosable; dump them
    # before tearing the fixture down.
    echo "=== CI fixture failed (exit $code); dumping logs ==="
    "${compose[@]}" ps -a || true
    "${compose[@]}" logs --no-color --tail 100 dashboard fixture sync-worker pg || true
    echo "=== release agent log ==="
    cat "$dir/agent.log" 2>/dev/null || echo "(no agent log)"
    echo "=== release state ==="
    cat "$dir/state.json" 2>/dev/null || echo "(no state.json)"
    echo "=== end of failure dump ==="
  fi
  if [[ -n ${pid:-} ]]; then kill "$pid" || true; fi
  "${compose[@]}" down -v
  exit "$code"
}
trap cleanup EXIT
"${compose[@]}" up -d --pull never pg fixture
test "$(docker network inspect -f '{{.Internal}}' "$network")" = true
export KR_AGENT_BIND=$(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' "$network")
sql() {
  "${compose[@]}" exec -T pg psql -X -v ON_ERROR_STOP=1 -U postgres -Atc "$1"
}
for i in {1..30}; do
  if "${compose[@]}" exec -T pg pg_isready -U postgres; then break; fi
  sleep 1
done
migrate() {
  docker run --rm --network "$network" -e ANALYTICS_DATABASE_URL=postgresql://postgres:disposable@pg:5432/postgres \
    --entrypoint node "kr-dashboard:$1" db/migrate.cjs
}
migrate baseline
migrate candidate
history=$(sql 'SELECT filename FROM schema_migrations ORDER BY filename')
test -n "$history"
test "$history" = "$(find candidate/db/migrations -name '*.sql' -printf '%f\n' | sort)"
migrate candidate
test "$history" = "$(sql 'SELECT filename FROM schema_migrations ORDER BY filename')"
echo 'PostgreSQL 16 migrations verified on ephemeral database'
"${compose[@]}" up -d --no-deps --pull never dashboard sync-worker
check_sync() {
  local label=${1:-sync}
  echo "check_sync[$label]: waiting for worker cycle + mirror/revenue 3|60000"
  local logs tx revenue cycle
  for i in {1..60}; do
    # Capture logs instead of piping to grep -q: under pipefail, grep
    # exiting on first match can SIGPIPE compose and fail the check
    # even though the cycle completed.
    logs=$("${compose[@]}" logs --no-color sync-worker 2>/dev/null || true)
    tx=$(sql "SELECT count(*),sum(cash_amount)::int FROM transactions WHERE NOT is_deleted" 2>/dev/null || echo '<sql failed>')
    revenue=$(sql "SELECT sum(transaction_count),sum(total_revenue)::int FROM analytics_daily_revenue WHERE apartment_location='Fixture'" 2>/dev/null || echo '<sql failed>')
    cycle=no
    [[ $logs == *'Cycle complete:'* ]] && cycle=yes
    if [[ $cycle == yes && $tx == '3|60000' && $revenue == '3|60000' ]]; then
      echo "check_sync[$label]: Worker cycle and PostgreSQL mirror + revenue verified (tx=$tx revenue=$revenue)"
      return
    fi
    if (( i % 15 == 0 )); then
      echo "check_sync[$label]: attempt $i/60 cycle_logged=$cycle tx=$tx revenue=$revenue"
    fi
    sleep 1
  done
  echo "check_sync[$label] FAILED after 60 attempts: cycle_logged=$cycle tx=$tx revenue=$revenue (expected cycle=yes tx=3|60000 revenue=3|60000)"
  "${compose[@]}" logs --tail 30 sync-worker fixture
  exit 1
}
check_sync initial
node candidate/ops/release-agent.mjs >"$dir/agent.log" 2>&1 &
pid=$!
# Fail fast with evidence if the dashboard container cannot reach the agent
# on the host gateway (or the auth fixture) before involving Chromium.
for i in {1..15}; do
  if kill -0 "$pid" 2>/dev/null && \
     "${compose[@]}" exec -T dashboard node -e '
       const agent = fetch(new URL("/release", process.env.KR_DEPLOY_AGENT), {
         headers: { Authorization: "Bearer " + process.env.KR_DEPLOY_TOKEN },
         signal: AbortSignal.timeout(3000),
       });
       const auth = fetch(process.env.NEXT_PUBLIC_SUPABASE_URL + "/auth/v1/user", {
         signal: AbortSignal.timeout(3000),
       });
       Promise.all([agent, auth]).then(async ([a, b]) => {
         console.log("agent /release:", a.status, await a.text());
         console.log("fixture /auth/v1/user:", b.status);
         if (!a.ok || !b.ok) process.exit(1);
       }).catch(err => { console.error("reachability check failed:", err.message); process.exit(1); });
     '; then
    echo 'Dashboard container reaches release agent and auth fixture'
    break
  fi
  if [[ $i -eq 15 ]]; then
    echo 'Dashboard container cannot reach release agent/auth fixture; see dump below'
    exit 1
  fi
  sleep 1
done
docker run --rm --network "$network" -v "$dir/browser:/checks:ro" \
  mcr.microsoft.com/playwright:v1.51.1-noble node /checks/buttons.mjs "$base" "$next"
echo 'Post-browser stage: re-verify sync, migration history, then agent assertions'
check_sync post-browser
actual_history=$(sql 'SELECT filename FROM schema_migrations ORDER BY filename')
if [[ $actual_history != "$history" ]]; then
  echo 'Migration history changed after browser switches! expected:'
  echo "$history"
  echo 'actual:'
  echo "$actual_history"
  exit 1
fi
echo 'Migration history unchanged after browser switches'
node --input-type=module - "$base" "$next" <<'JS'
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
const [, , base, next] = process.argv;
const url = 'http://' + process.env.KR_AGENT_BIND + ':9173/release';
const headers = { Authorization: 'Bearer ' + process.env.KR_DEPLOY_TOKEN };
const post = (action, expected, target) => fetch(url, {
  method: 'POST', headers, body: JSON.stringify({action, expected, target}),
  signal: AbortSignal.timeout(30000)
});
async function wait(current, status) {
  let last = '';
  for (let i=0; i<120; i++) {
    const res = await fetch(url, {headers, signal: AbortSignal.timeout(120000)});
    assert.equal(res.status, 200);
    const data = await res.json();
    const seen = data.status + ' ' + data.current;
    if (seen !== last) { last = seen; console.log('agent state:', seen); }
    if (data.status !== 'running') {
      assert.equal(data.status, status);
      assert.equal(data.current, current);
      console.log(status, current);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw Error('Timeout');
}
console.log('agent assertions: unauthenticated and conflict checks');
assert.equal((await fetch(url, {signal: AbortSignal.timeout(30000)})).status, 403);
assert.equal((await post('update', next, next)).status, 409);
assert.equal((await post('rollback', base, base)).status, 409);
console.log('agent assertions: update base -> next');
assert.equal((await post('update', base, next)).status, 202);
assert.equal((await post('update', base, next)).status, 409);
await wait(next, 'success');
console.log('agent assertions: rollback next -> base');
assert.equal((await post('rollback', next, base)).status, 202);
await wait(base, 'success');
// Fail only the candidate worker after replacement. Baseline must recover.
const path = process.env.KR_RELEASE_DIR + '/compose.yml';
writeFileSync(path, readFileSync(path,'utf8').replace('"node", "dist/index.js"',
    '"node", "-e", "if(process.env.KR_BUILD_SHA===\'' + next + '\')process.exit(1);require(\'./dist/index.js\')"'));
console.log('agent assertions: update with broken candidate worker must restore base');
assert.equal((await post('update', base, next)).status, 202);
await wait(base, 'restored');
console.log('Update, manual rollback and automatic recovery verified offline');
JS
