#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d "$RUNNER_TEMP/kr.XXXXXX")
export KR_RELEASE_DIR="$dir"
export KR_DEPLOY_TOKEN="$(openssl rand -hex 32)"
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
pair baseline "$base" > "$dir/state.json.tmp"
printf '{"status":"idle","current":%s}' "$(cat "$dir/state.json.tmp")" > "$dir/state.json"
pair candidate "$next" > "$dir/candidate.json"
export KR_WEB_IMAGE="kr-dashboard:$base" KR_WORKER_IMAGE="kr-worker:$base"
cat > "$dir/compose.yml" <<'YAML'
services:
  dashboard:
    image: ${KR_WEB_IMAGE}
    network_mode: none
    environment:
      HOSTNAME: 127.0.0.1
    command: ["node", "server.js"]
  sync-worker:
    image: ${KR_WORKER_IMAGE}
    network_mode: none
    command: ["node", "-e", "require('http').createServer((req,res)=>res.end(JSON.stringify({status:'ok',lastSync:{rowsSynced:1}}))).listen(9090)"]
YAML
compose=(docker compose -f "$dir/compose.yml")
"${compose[@]}" up -d --pull never
node candidate/ops/release-agent.mjs &
pid=$!
trap 'kill "$pid" || true; "${compose[@]}" down' EXIT
sleep 5
node --input-type=module - "$base" "$next" <<'JS'
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
const [, , base, next] = process.argv;
const url = 'http://127.0.0.1:9173/release';
const headers = { Authorization: 'Bearer ' + process.env.KR_DEPLOY_TOKEN };
const post = (action, expected, target) => fetch(url, {
  method: 'POST', headers, body: JSON.stringify({action, expected, target})
});
async function wait(current, status) {
  for (let i=0; i<120; i++) {
    const res = await fetch(url, {headers, signal: AbortSignal.timeout(120000)});
    assert.equal(res.status, 200);
    const data = await res.json();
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
assert.equal((await fetch(url)).status, 403);
assert.equal((await post('update', next, next)).status, 409);
assert.equal((await post('rollback', base, next)).status, 409);
assert.equal((await post('update', base, next)).status, 202);
assert.equal((await post('update', base, next)).status, 409);
await wait(next, 'success');
assert.equal((await post('rollback', next, base)).status, 202);
await wait(base, 'success');
// Fail only the candidate worker after replacement. Baseline must recover.
const path = process.env.KR_RELEASE_DIR + '/compose.yml';
writeFileSync(path, readFileSync(path,'utf8').replace("require('http')",
    "if(process.env.KR_BUILD_SHA==='" + next + "')process.exit(1);require('http')"));
assert.equal((await post('update', base, next)).status, 202);
await wait(base, 'restored');
console.log('Update, manual rollback and automatic recovery verified offline');
JS
