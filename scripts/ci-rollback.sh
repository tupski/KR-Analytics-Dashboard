#!/usr/bin/env bash
set -euo pipefail
# Diagnosis: mirror output to a file; on failure emit the tail as a
# workflow annotation so the failing stage is visible without log access.
exec > >(tee "$RUNNER_TEMP/ci-rollback.log") 2>&1
emit_tail() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    sleep 1
    { grep -E "^\[buttons\]|^\[browser\]|^check_sync|^Post-browser|reachability|^agent |agent assertions|switch|activation|blocked|restored|verified|Restored|migrations verified|fixture failed|Expected|Chromium|Browser update|TimeoutError|AssertionError|FAILED|state:" "$RUNNER_TEMP/ci-rollback.log" | tail -n 40; echo ---AGENT---; grep -A6 "release agent log" "$RUNNER_TEMP/ci-rollback.log" | head -8; echo ---DASH---; grep -E "dashboard-1" "$RUNNER_TEMP/ci-rollback.log" | grep -v fetchAppSettings | tail -n 10; } | tail -c 3500 > "$RUNNER_TEMP/ci-tail.txt" || true
    python3 - "$RUNNER_TEMP/ci-tail.txt" <<'PYEOF' || true
import pathlib, sys
t = pathlib.Path(sys.argv[1]).read_text(errors="replace")
esc = t.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
print("::error title=ci-rollback tail::" + esc)
PYEOF
  fi
}
trap emit_tail EXIT
: "${RUNNER_TEMP:?Run on a disposable CI runner}"
archive="$RUNNER_TEMP/kr-previous.tar"
for tree in baseline candidate; do
  sha=$(git -C "$tree" rev-parse HEAD)
  for service in dashboard worker; do
    context="$tree"
    if [[ $service == worker ]]; then
      context="$tree/sync-worker"
    fi
    recipe="$context/Dockerfile"
    # The old dashboard recipe omits dependencies required by root tsconfig.
    # Supply those dependencies only for the legacy baseline build in CI.
    if [[ $tree == baseline && $service == dashboard ]] &&
       ! grep -q 'npm ci --prefix sync-worker' "$recipe"; then
      recipe="$RUNNER_TEMP/legacy.Dockerfile"
      cp candidate/.dockerignore "$recipe.dockerignore"
      sed '/^COPY [.] [.]$/i COPY sync-worker/package.json sync-worker/package-lock.json ./sync-worker/\nRUN npm ci --prefix sync-worker --ignore-scripts' "$context/Dockerfile" > "$recipe"
    fi
    docker build -f "$recipe" --label "org.opencontainers.image.revision=$sha" \
      --build-arg "GIT_SHA=$sha" --build-arg "BUILD_TIME=$(date -u +%FT%TZ)" \
      -t "kr-$service:$tree" "$context"
  done
done

smoke() {
  local tree=$1
  local sha
  sha=$(git -C "$tree" rev-parse HEAD)
  for service in dashboard worker; do
    test "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "kr-$service:$tree")" = "$sha"
    if [[ $tree == candidate ]]; then
      docker run --rm --network none --entrypoint node "kr-$service:$tree" \
        -e 'if(process.env.KR_BUILD_SHA !== process.argv[1] || !Number.isFinite(Date.parse(process.env.KR_BUILD_TIME))) process.exit(1)' "$sha"
    fi
  done
  docker run --rm --network none --entrypoint node "kr-worker:$tree" --check dist/index.js
  docker run --rm --network none --entrypoint node "kr-dashboard:$tree" -e '
    const fs = require("node:fs")
    console.log("Next build", fs.readFileSync(".next/BUILD_ID","utf8"))
    process.env.HOSTNAME = "127.0.0.1"
    require("./server.js")
    async function check() {
      for (let attempt=0; attempt<30; attempt++) {
        try {
          const res = await fetch("http://127.0.0.1:3000/login")
          if (!res.ok) throw Error("login " + res.status)
          const html = await res.text()
          const assets = [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)]
          if (!assets.some(m => m[1].includes(".js"))) throw Error("Missing JS")
          for (const [,url] of assets) {
            const asset = await fetch("http://127.0.0.1:3000" + url)
            if (!asset.ok || !(await asset.arrayBuffer()).byteLength) throw Error(url)
          }
          process.exit(0)
        } catch (err) {
          if (attempt === 29) throw err
          await new Promise(resolve => setTimeout(resolve, 1000))
        }
      }
    }
    check().catch(err => { console.error(err); process.exit(1) })
  '
}

smoke baseline
docker image save -o "$archive" kr-dashboard:baseline kr-worker:baseline
before=$(docker image inspect -f '{{.Id}}' kr-dashboard:baseline kr-worker:baseline)
docker image rm kr-dashboard:baseline kr-worker:baseline
smoke candidate
docker image load -i "$archive"
test "$before" = "$(docker image inspect -f '{{.Id}}' kr-dashboard:baseline kr-worker:baseline)"
smoke baseline
echo "Restored and verified both baseline image IDs and offline smoke checks"

bash candidate/scripts/ci-settings-release.sh
