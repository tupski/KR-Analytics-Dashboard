# Versi & Deployment — alur update tanpa repot

Tujuan: operator tidak perlu SSH/pull/build manual setiap ada update, tetapi
**tidak ada update yang terpasang otomatis**. Semua switch versi menunggu
klik super_admin di **Pengaturan → Versi & Deployment**.

## Alur sehari-hari (setelah aktivasi sekali)

1. Buka **Pengaturan → Versi & Deployment**. Di atas tampil commit terpasang
   + waktu build. Di bawah ada indikator dari GitHub: *Sudah versi terbaru*
   atau *Update tersedia* (commit, pesan, tanggal).
2. Klik **Periksa update** untuk memeriksa ulang (opsional).
3. Klik **Siapkan update**. Release agent di server mengambil commit terbaru
   branch rilis (`feature/local-analytics-db`), membangun pasangan image
   dashboard + sync worker, dan menyimpannya sebagai kandidat. Dashboard
   yang berjalan **tidak diganti** pada tahap ini. Progress tampil di panel;
   build di VPS kecil bisa beberapa menit.
4. Setelah status *Update siap dipasang*, klik **Update** dan konfirmasi.
   Dashboard + worker diganti bersamaan ke pasangan image commit yang sama,
   lalu diverifikasi (login dashboard + health worker). Bila verifikasi
   gagal, agent otomatis memulihkan pasangan sebelumnya.
5. **Rollback** memasang kembali pasangan image sebelumnya dengan cara yang
   sama. Hanya satu versi sebelumnya yang disimpan.

Bila update mengubah struktur database (ada migrasi baru), panel menampilkan
peringatan dan checkbox persetujuan. Migrasi dijalankan dashboard versi baru
saat start (`db/start.cjs`). Rollback mengembalikan image lama, **tetapi
perubahan database tidak ikut dibatalkan** — migrasi yang aditif (tabel/kolom
baru) biasanya aman untuk kode lama, migrasi destruktif tidak.

## Aktivasi sekali jalan di VPS

Prasyarat: stack sedang jalan dari checkout ini (default
`/www/docker/kr-analytics-dashboard`), Node 20+ dan Docker di host, akses
root/sudo. Jalankan **sekali**:

```bash
cd /www/docker/kr-analytics-dashboard
git pull origin feature/local-analytics-db
sudo bash ops/activate.sh /www/docker/kr-analytics-dashboard --yes
```

Script itu (lihat `ops/activate.sh` untuk detail persisnya):

1. Men-tag image yang sedang jalan sebagai `kr-dashboard:pre-activation-<waktu>`
   dan `kr-worker:pre-activation-<waktu>` (jalan pulang manual).
2. Membangun pasangan image dari commit checkout saat ini, ditag
   `kr-dashboard:<commit>` / `kr-worker:<commit>` dengan identitas versi
   (`GIT_SHA`/`BUILD_TIME`) — inilah yang membuat commit + waktu build tampil
   di panel.
3. Menulis state agent di `/opt/kr-analytics-release/` (`state.json`,
   `candidate.json`, `agent.env`, salinan `release-agent.mjs`; mode 600,
   folder 700).
4. Menambahkan `KR_DEPLOY_AGENT` + `KR_DEPLOY_TOKEN` (token acak 32 byte) ke
   `.env` dashboard, dengan backup `.env.bak-<waktu>`.
5. Memasang rule firewall sempit: hanya subnet network compose dashboard
   yang boleh ke `gateway:9173` (chain `INPUT`, plus `DOCKER-USER` bila ada;
   idempotent dan persisten lewat systemd `kr-release-agent-firewall`).
   Firewall host seperti aaPanel memblokir trafik container → host secara
   default, jadi tanpa rule ini dashboard timeout menghubungi agent walau
   agent menjawab dari host. Port 9173 **tidak** dibuka ke internet.
   Lalu memasang systemd service `kr-release-agent` dan menjalankannya.
   Agent hanya bind ke gateway bridge Docker dashboard (port 9173),
   **bukan** ke internet; dashboard menjangkaunya lewat IP gateway network
   compose yang sama (diisi `KR_DEPLOY_AGENT` oleh script aktivasi; bukan
   `host.docker.internal`, yang di Linux menunjuk gateway bridge default).
   Agent sengaja tetap di host, bukan container di network compose: agent
   butuh akses Docker host (setara root) dan tidak boleh ikut terganti saat
   update dirinya sendiri.
6. Me-recreate container dashboard + worker dari pasangan image baru
   (Postgres tidak disentuh), lalu memverifikasi `/login` dan health worker.

Verifikasi manual setelahnya:

```bash
systemctl status kr-release-agent
docker ps --format '{{.Names}} {{.Status}}'   # kr-dashboard harus (healthy)
iptables -L INPUT -n --line-numbers | grep 9173   # rule subnet compose -> gateway:9173
docker exec kr-dashboard printenv KR_DEPLOY_AGENT  # http://<gateway>:9173
```

Bila panel Versi & Deployment bilang status rilis gagal dimuat/timeout
padahal agent aktif, hampir pasti rule firewall di atas hilang (mis.
firewall panel di-reset) — jalankan ulang script aktivasi; token dan versi
sebelumnya dipertahankan.

Lalu buka Pengaturan → Versi & Deployment: commit terpasang harus sama
dengan `git rev-parse HEAD` di checkout, status rilis *Siap*.

Script aman dijalankan ulang (mis. gateway Docker berubah karena network
dibuat ulang): token dan versi sebelumnya dipertahankan.

## Keamanan & batasan

- Hanya **super_admin** yang bisa melihat status/meminta prepare/update/
  rollback (server action memeriksa role sebelum menghubungi agent).
- Agent hanya menerima token Bearer yang sama dengan di `.env`, hanya dari
  bridge Docker, dan tidak pernah menerima image/branch/repo/command dari
  user. Repo + branch rilis tetap dari konfigurasi agent
  (`KR_REPO_URL`, `KR_RELEASE_BRANCH` di `/opt/kr-analytics-release/agent.env`).
- Agent berjalan sebagai root karena butuh akses Docker — akses Docker pada
  dasarnya setara root di host. Karena itu token dan folder release harus
  tetap 600/700, dan port 9173 jangan pernah dibuka ke publik. Periksa
  firewall VPS tidak membuka 9173.
- Pasangan image diverifikasi dua kali: ID image + label revision OCI saat
  staging dan sebelum switch, lalu image container yang benar-benar jalan +
  health setelah switch. Switch yang gagal memulihkan pasangan sebelumnya;
  status `blocked` berarti perlu pemeriksaan operator sebelum switch lain
  (samakan container yang jalan dengan `state.json`).
- Prepare membangun image dari branch rilis apa adanya. Artinya siapa pun
  yang bisa push/merge ke branch itu pada dasarnya bisa menyiapkan kode yang
  akan dipasang saat operator klik Update. Jaga akses branch tersebut;
  indikator update menampilkan pesan commit agar operator bisa menilai dulu.
- Build saat prepare memakai CPU/RAM VPS yang sama dengan production.
  Dashboard lama tetap melayani selama build, tetapi di VPS kecil build bisa
  membuat respons melambat sementara. Siapkan update di jam sepi bila perlu.
- Indikator *Update tersedia* membaca API GitHub (repo publik). Bila repo
  dibuat private atau GitHub tidak terjangkau, indikator menampilkan
  *Tidak bisa memeriksa* — tombol Siapkan update tetap bekerja karena agent
  memakai git langsung.
- Rollback hanya satu generasi. Image lama di luar pasangan
  current/previous tidak dibersihkan otomatis; bersihkan berkala dengan
  `docker image prune` secara sadar (jangan hapus tag commit current/previous).

## Deploy manual (cadangan)

Bila agent belum aktif atau status `blocked`, cara lama tetap berlaku.
Sertakan identitas versi agar panel akurat:

```bash
cd /www/docker/kr-analytics-dashboard
git pull origin feature/local-analytics-db
export KR_BUILD_SHA=$(git rev-parse HEAD) KR_BUILD_TIME=$(date -u +%FT%TZ)
docker compose build dashboard sync-worker
docker compose up -d dashboard sync-worker
```

Setelah deploy manual seperti ini, state agent tidak lagi cocok dengan
container yang jalan — jalankan ulang `ops/activate.sh ... --yes` untuk
menyelaraskan (versi manual itu menjadi current, versi agent sebelumnya
menjadi previous/rollback).
