#!/usr/bin/env bash
# Aktivasi sekali jalan: tombol Update/Rollback di Pengaturan > Versi & Deployment.
#
# Yang dilakukan script ini (sekali saja, sebagai root di VPS):
#   1. Build pasangan image dashboard+worker dari commit checkout saat ini,
#      ditag kr-dashboard:<commit> / kr-worker:<commit> + identitas versi.
#   2. Tulis state awal release agent di /opt/kr-analytics-release (mode 600).
#   3. Pasang rule firewall sempit subnet compose -> gateway:9173 saja
#      (persisten via systemd) + systemd service kr-release-agent (bind
#      hanya ke gateway bridge Docker, token acak, tidak ke internet).
#   4. Tambahkan KR_DEPLOY_AGENT/KR_DEPLOY_TOKEN ke .env dashboard.
#   5. Recreate container dashboard+worker dari pasangan image itu dan
#      verifikasi login + health worker. Postgres tidak disentuh.
#
# Sesudah ini update cukup dari Pengaturan: Periksa -> Siapkan -> Update.
# Script aman dijalankan ulang (token & versi sebelumnya dipertahankan).
set -euo pipefail

APP_DIR="${1:-/www/docker/kr-analytics-dashboard}"
RELEASE_DIR="${KR_RELEASE_DIR:-/opt/kr-analytics-release}"
BRANCH="${KR_RELEASE_BRANCH:-feature/local-analytics-db}"
REPO_URL="${KR_REPO_URL:-https://github.com/tupski/KR-Analytics-Dashboard.git}"

if [[ "${2:-}" != "--yes" && "${1:-}" != "--yes" ]]; then
  echo "Script ini akan rebuild + recreate container dashboard & sync-worker (postgres aman)."
  echo "Jalankan lagi dengan --yes bila sudah yakin:"
  echo "  sudo bash ops/activate.sh $APP_DIR --yes"
  exit 1
fi
[[ "$APP_DIR" == "--yes" ]] && APP_DIR=/www/docker/kr-analytics-dashboard

cd "$APP_DIR"
command -v docker >/dev/null || { echo "docker tidak ditemukan"; exit 1; }
command -v node >/dev/null || { echo "node tidak ditemukan di host (butuh Node 20+)"; exit 1; }
[[ -f docker-compose.yml && -f .env ]] || { echo "docker-compose.yml/.env tidak ada di $APP_DIR"; exit 1; }
[[ -f ops/release-agent.mjs ]] || { echo "ops/release-agent.mjs tidak ada — pull branch terbaru dulu"; exit 1; }

SHA=$(git rev-parse HEAD)
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || { echo "Commit checkout tidak valid: $SHA"; exit 1; }
echo "== Commit terpasang: $SHA"

# Gateway bridge Docker tempat dashboard berada: agent bind ke sini saja,
# sehingga hanya container di bridge itu yang bisa menjangkaunya.
GATEWAY=$(docker inspect kr-dashboard \
  --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}' 2>/dev/null || true)
if [[ -z "$GATEWAY" ]]; then
  echo "Container kr-dashboard tidak ditemukan / gateway kosong."
  echo "Pastikan stack sedang jalan (docker compose up -d) lalu ulangi."
  exit 1
fi
echo "== Agent akan bind ke gateway Docker: $GATEWAY:9173 (bukan internet)"

# Subnet network compose dashboard: satu-satunya sumber yang boleh
# menjangkau agent. Firewall host (mis. aaPanel) umumnya memblokir trafik
# container -> host secara default, jadi tanpa rule sempit di bawah ini
# dashboard timeout menghubungi agent walau agent menjawab dari host.
NETWORK=$(docker inspect kr-dashboard \
  --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' 2>/dev/null || true)
SUBNET=""
if [[ -n "$NETWORK" ]]; then
  SUBNET=$(docker network inspect "$NETWORK" \
    --format '{{range .IPAM.Config}}{{.Subnet}}{{"\n"}}{{end}}' 2>/dev/null \
    | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$' | head -1 || true)
fi
if [[ -z "$SUBNET" ]]; then
  echo "Subnet network compose dashboard tidak terdeteksi (network: ${NETWORK:-tidak diketahui})."
  echo "Rule firewall sempit tidak bisa dibuat; verifikasi akhir kemungkinan gagal."
else
  echo "== Subnet compose yang diizinkan ke agent: $SUBNET -> $GATEWAY:9173"
fi

mkdir -p "$RELEASE_DIR"
chmod 700 "$RELEASE_DIR"

# Rule firewall sempit + persisten. Trafik container -> IP gateway host
# masuk chain INPUT (bukan FORWARD); DOCKER-USER ditambah bila ada untuk
# konfigurasi bridge yang meneruskan frame lewat FORWARD. Idempotent:
# cek -C dulu sebelum -I. TIDAK membuka 9173 ke internet/0.0.0.0 — hanya
# subnet compose dashboard ke alamat gateway itu sendiri.
# Alternatif agent di dalam network compose ditolak: agent butuh akses
# Docker host (setara root) dan akan ikut terganti saat update dirinya.
cat > "$RELEASE_DIR/firewall.sh" <<'FW'
#!/usr/bin/env bash
# Izinkan HANYA subnet compose dashboard -> gateway:9173 (release agent).
set -u
SUBNET="${1:?subnet compose wajib}"
GATEWAY="${2:?gateway wajib}"
command -v iptables >/dev/null || { echo "iptables tidak ditemukan"; exit 1; }
add_rule() {
  local chain="$1"
  if iptables -C "$chain" -s "$SUBNET" -d "$GATEWAY/32" -p tcp --dport 9173 \
       -m comment --comment kr-release-agent -j ACCEPT 2>/dev/null; then
    echo "Rule $chain sudah ada: $SUBNET -> $GATEWAY:9173"
  else
    iptables -I "$chain" 1 -s "$SUBNET" -d "$GATEWAY/32" -p tcp --dport 9173 \
      -m comment --comment kr-release-agent -j ACCEPT
    echo "Rule $chain ditambahkan: $SUBNET -> $GATEWAY:9173"
  fi
}
add_rule INPUT
if iptables -L DOCKER-USER -n >/dev/null 2>&1; then
  add_rule DOCKER-USER
fi
FW
chmod 700 "$RELEASE_DIR/firewall.sh"
if [[ -n "$SUBNET" ]]; then
  cat > /etc/systemd/system/kr-release-agent-firewall.service <<EOF
[Unit]
Description=Rule firewall sempit release agent KR Analytics (subnet compose -> gateway:9173)
After=docker.service network-online.target
Before=kr-release-agent.service

[Service]
Type=oneshot
ExecStart=/bin/bash $RELEASE_DIR/firewall.sh $SUBNET $GATEWAY
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable kr-release-agent-firewall.service >/dev/null 2>&1 || true
  if bash "$RELEASE_DIR/firewall.sh" "$SUBNET" "$GATEWAY"; then
    echo "== Rule firewall agent terpasang (persisten via systemd kr-release-agent-firewall)"
  else
    echo "PERINGATAN: rule firewall gagal dipasang. Dashboard mungkin tidak bisa menjangkau agent;"
    echo "verifikasi akhir akan membuktikannya. Cek manual: iptables -L INPUT -n --line-numbers | grep 9173"
  fi
fi

# Token: pakai ulang bila sudah ada agar .env lama tetap cocok.
if [[ -f "$RELEASE_DIR/agent.env" ]] && grep -q '^KR_DEPLOY_TOKEN=' "$RELEASE_DIR/agent.env"; then
  TOKEN=$(grep '^KR_DEPLOY_TOKEN=' "$RELEASE_DIR/agent.env" | head -1 | cut -d= -f2-)
else
  TOKEN=$(openssl rand -hex 32)
fi

# Tag image yang sedang jalan sebagai jalan pulang aktivasi.
# Pasangan container -> nama tag eksplisit agar tidak tertukar:
#   kr-dashboard   -> kr-dashboard:pre-activation-<stamp>
#   kr-sync-worker -> kr-worker:pre-activation-<stamp>
# Image container yang masih jalan bisa saja sudah ter-prune (dangling)
# dari disk; itu bukan alasan menggagalkan aktivasi karena pasangan image
# baru tetap dibangun dari commit saat ini di langkah berikutnya.
STAMP=$(date +%Y%m%d%H%M%S)
tag_image_lama() {
  local container="$1" tag="$2" current_image
  current_image=$(docker inspect "$container" --format '{{.Image}}' 2>/dev/null || true)
  if [[ -z "$current_image" ]]; then
    echo "PERINGATAN: container $container tidak ditemukan, penandaan image lama dilewati."
    return 0
  fi
  if ! docker image inspect "$current_image" >/dev/null 2>&1; then
    echo "PERINGATAN: image lama $container ($current_image) sudah tidak ada di disk (mungkin ter-prune), penandaan dilewati. Aktivasi lanjut; pasangan image baru dibangun dari commit saat ini."
    return 0
  fi
  if docker tag "$current_image" "$tag"; then
    echo "== Image lama $container ditag $tag"
  else
    echo "PERINGATAN: gagal menandai image lama $container sebagai $tag, aktivasi tetap lanjut."
  fi
}
tag_image_lama kr-dashboard "kr-dashboard:pre-activation-$STAMP"
tag_image_lama kr-sync-worker "kr-worker:pre-activation-$STAMP"

echo "== Build pasangan image $SHA (dashboard lalu worker)…"
BUILD_TIME=$(date -u +%FT%TZ)
docker build --build-arg "GIT_SHA=$SHA" --build-arg "BUILD_TIME=$BUILD_TIME" \
  -t "kr-dashboard:$SHA" .
docker build --build-arg "GIT_SHA=$SHA" --build-arg "BUILD_TIME=$BUILD_TIME" \
  -t "kr-worker:$SHA" ./sync-worker

# Identitas skema harus sama persis dengan hitungan agent (hash folder migrasi).
SCHEMA=$(node -e '
  const { createHash } = require("node:crypto");
  const fs = require("node:fs");
  const hash = createHash("sha256");
  for (const name of fs.readdirSync("db/migrations").filter(n => n.endsWith(".sql")).sort()) {
    hash.update(name + "\0");
    hash.update(fs.readFileSync("db/migrations/" + name));
    hash.update("\0");
  }
  console.log("mig-" + hash.digest("hex").slice(0, 16));
')
DASH_ID=$(docker image inspect -f '{{.Id}}' "kr-dashboard:$SHA")
WORK_ID=$(docker image inspect -f '{{.Id}}' "kr-worker:$SHA")
CURRENT_JSON="{\"revision\":\"$SHA\",\"schema\":\"$SCHEMA\",\"dashboard\":\"$DASH_ID\",\"sync-worker\":\"$WORK_ID\"}"

# Pertahankan "previous" lama bila aktivasi diulang pada commit yang sama.
PREVIOUS_JSON=null
if [[ -f "$RELEASE_DIR/state.json" ]]; then
  PREVIOUS_JSON=$(node -e '
    try {
      const s = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      console.log(JSON.stringify(s.current.revision === process.argv[2] ? (s.previous ?? null) : s.current));
    } catch { console.log("null"); }
  ' "$RELEASE_DIR/state.json" "$SHA")
fi
printf '{"current":%s,"previous":%s,"status":"idle"}' "$CURRENT_JSON" "$PREVIOUS_JSON" \
  > "$RELEASE_DIR/state.json.tmp"
printf '%s' "$CURRENT_JSON" > "$RELEASE_DIR/candidate.json.tmp"
chmod 600 "$RELEASE_DIR/state.json.tmp" "$RELEASE_DIR/candidate.json.tmp"
mv "$RELEASE_DIR/state.json.tmp" "$RELEASE_DIR/state.json"
mv "$RELEASE_DIR/candidate.json.tmp" "$RELEASE_DIR/candidate.json"

cp ops/release-agent.mjs "$RELEASE_DIR/release-agent.mjs"
cat > "$RELEASE_DIR/agent.env" <<EOF
KR_DEPLOY_TOKEN=$TOKEN
KR_RELEASE_DIR=$RELEASE_DIR
KR_AGENT_BIND=$GATEWAY
KR_AGENT_SUBNET=$SUBNET
KR_COMPOSE_FILE=$APP_DIR/docker-compose.yml
KR_REPO_DIR=$RELEASE_DIR/repo
KR_REPO_URL=$REPO_URL
KR_RELEASE_BRANCH=$BRANCH
EOF
chmod 600 "$RELEASE_DIR/agent.env"

# Dashboard membaca KR_DEPLOY_* dari .env (env_file di compose).
cp .env ".env.bak-$STAMP"
chmod 600 ".env.bak-$STAMP"
# Endpoint memakai IP gateway network compose yang sama dengan alamat bind
# agent. JANGAN host.docker.internal: di Linux nama itu resolve ke gateway
# bridge default (docker0, mis. 172.17.0.1), bukan gateway network compose
# (mis. 172.19.0.1) tempat agent bind — dashboard tidak akan menjangkaunya.
for kv in "KR_DEPLOY_AGENT=http://$GATEWAY:9173" "KR_DEPLOY_TOKEN=$TOKEN"; do
  key="${kv%%=*}"
  if grep -q "^$key=" .env; then
    sed -i "s|^$key=.*|$kv|" .env
  else
    printf '\n%s\n' "$kv" >> .env
  fi
done
chmod 600 .env
echo "== .env diperbarui (backup: .env.bak-$STAMP)"

cat > /etc/systemd/system/kr-release-agent.service <<EOF
[Unit]
Description=KR Analytics release agent (update/rollback pasangan image)
After=docker.service network-online.target
Requires=docker.service

[Service]
Type=simple
EnvironmentFile=$RELEASE_DIR/agent.env
ExecStart=$(command -v node) $RELEASE_DIR/release-agent.mjs
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now kr-release-agent.service
sleep 2
systemctl is-active --quiet kr-release-agent.service || {
  echo "Agent gagal start. Cek: journalctl -u kr-release-agent -n 50"
  exit 1
}
echo "== Release agent aktif (systemd: kr-release-agent)"

echo "== Recreate dashboard + worker dari pasangan image $SHA…"
KR_WEB_IMAGE="kr-dashboard:$SHA" KR_WORKER_IMAGE="kr-worker:$SHA" \
  docker compose up -d --no-deps --no-build --pull never dashboard sync-worker

echo "== Verifikasi…"
DASH_PORT=$(grep -E '^DASHBOARD_PORT=' .env | tail -1 | cut -d= -f2- || true)
ok=""
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null "http://127.0.0.1:${DASH_PORT:-3031}/login" \
     && docker exec kr-sync-worker node -e \
       'fetch("http://127.0.0.1:9090/health").then(r=>r.json()).then(h=>process.exit(h.status==="ok"?0:1)).catch(()=>process.exit(1))'; then
    ok=1; break
  fi
  sleep 2
done
if [[ -z "$ok" ]]; then
  echo "Verifikasi gagal. Bila tag pre-activation tadi berhasil dibuat, container lama bisa dipulihkan dengan:"
  echo "  KR_WEB_IMAGE=kr-dashboard:pre-activation-$STAMP KR_WORKER_IMAGE=kr-worker:pre-activation-$STAMP docker compose up -d --no-deps dashboard sync-worker"
  echo "Log: docker compose logs --tail 50 dashboard sync-worker"
  exit 1
fi
curl -fsS -H "Authorization: Bearer $TOKEN" "http://$GATEWAY:9173/release" >/dev/null \
  && echo "== Agent menjawab di $GATEWAY:9173"
# Bukti jalur sebenarnya: dari DALAM container dashboard ke endpoint env-nya.
# Curl dari host saja tidak membuktikan dashboard bisa menjangkau agent
# (mis. host.docker.internal resolve ke gateway bridge yang berbeda).
if docker exec kr-dashboard node -e \
  'fetch(process.env.KR_DEPLOY_AGENT + "/release", { headers: { Authorization: "Bearer " + process.env.KR_DEPLOY_TOKEN } }).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'; then
  echo "== Dashboard bisa menjangkau agent (terverifikasi dari dalam container)"
else
  echo "PERINGATAN: dashboard TIDAK bisa menjangkau agent di $GATEWAY:9173."
  # Kutip tunggal: $KR_DEPLOY_AGENT adalah env DI DALAM container, bukan
  # variabel shell host ini (set -u akan meledak bila diekspansi di sini).
  echo 'Cek endpoint dari dalam container: docker exec kr-dashboard printenv KR_DEPLOY_AGENT'
  echo "Cek rule firewall host: iptables -L INPUT -n --line-numbers | grep 9173"
  echo "Rule yang diharapkan: ACCEPT tcp dari ${SUBNET:-subnet compose} ke $GATEWAY port 9173."
  echo "Bila rule hilang (mis. firewall panel di-reset), jalankan ulang script aktivasi ini."
  exit 1
fi

cat <<EOF

Selesai. Buka Pengaturan > Versi & Deployment:
  - Commit terpasang harus $SHA
  - Status rilis: Siap
  - Update berikutnya: Periksa update -> Siapkan update -> Update
  - Rollback memakai pasangan image sebelumnya yang tersimpan.

Catatan: bila network Docker dibuat ulang dan gateway berubah, jalankan
script ini lagi (token & versi sebelumnya dipertahankan).
EOF
