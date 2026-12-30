// Separate operator process. Only an operator can stage image IDs and the Compose file.
//
// Selain switch pasangan image (update/rollback), agent bisa "prepare":
// fetch branch rilis yang tetap (KR_RELEASE_BRANCH) dari repo yang tetap
// (KR_REPO_URL) ke clone khusus (KR_REPO_DIR), build pasangan image
// dashboard+worker dari commit terbaru branch itu, lalu tulis candidate.json.
// Prepare TIDAK mengganti container yang berjalan — switch tetap butuh klik
// Update dari super_admin di Pengaturan. Agent tidak pernah menerima image,
// branch, repo, atau command pilihan user.
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);

const { KR_DEPLOY_TOKEN: token, KR_RELEASE_DIR: dir } = process.env;
if (!token || token.length < 32 || !dir?.startsWith('/')) throw Error('Missing agent configuration');
const composeFile = process.env.KR_COMPOSE_FILE || dir + '/compose.yml';
const composeProject = process.env.KR_COMPOSE_PROJECT || '';
const repoDir = process.env.KR_REPO_DIR || '';
const repoUrl = process.env.KR_REPO_URL || 'https://github.com/tupski/KR-Analytics-Dashboard.git';
const releaseBranch = process.env.KR_RELEASE_BRANCH || 'feature/local-analytics-db';
if (!/^[A-Za-z0-9._/-]+$/.test(releaseBranch) || releaseBranch.includes('..')) {
    throw Error('Invalid KR_RELEASE_BRANCH');
}

const read = name => JSON.parse(readFileSync(dir + '/' + name + '.json', 'utf8'));
let state = read('state');
const services = ['dashboard', 'sync-worker'];
const sha = /^[a-f0-9]{40}$/;
function validate(pair) {
    if (!sha.test(pair.revision) || !pair.schema ||
        !services.every(s => /^sha256:[a-f0-9]{64}$/.test(pair[s]))) throw Error('Invalid release');
    return pair;
}
validate(state.current);
if (state.previous) validate(state.previous);

function save(next) {
    writeFileSync(dir + '/state.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(dir + '/state.tmp', dir + '/state.json');
    state = next;
}

function saveCandidate(pair) {
    writeFileSync(dir + '/candidate.tmp', JSON.stringify(pair), { mode: 0o600 });
    renameSync(dir + '/candidate.tmp', dir + '/candidate.json');
}

function candidate() {
    const pair = validate(read('candidate'));
    return pair.revision === state.current.revision ? null : pair;
}

async function docker(pair, ...args) {
    const { stdout } = await exec('docker', args, {
        env: { ...process.env, KR_WEB_IMAGE: "kr-dashboard:" + pair.revision, KR_WORKER_IMAGE: "kr-worker:" + pair.revision },
        encoding: 'utf8', timeout: 60000,
    });
    return stdout.trim();
}

async function verifyImages(pair) {
    for (const service of services) {
        const tag = (service === 'dashboard' ? 'kr-dashboard:' : 'kr-worker:') + pair.revision;
        if (await docker(pair, 'image', 'inspect', '-f', '{{.Id}}', tag) !== pair[service]) throw Error('Tag mismatch');
        const revision = await docker(pair, 'image', 'inspect', '-f',
            '{{index .Config.Labels "org.opencontainers.image.revision"}}', pair[service]);
        if (revision !== pair.revision) throw Error('Revision mismatch');
    }
}

function compose(pair, ...args) {
    const project = composeProject ? ['-p', composeProject] : [];
    return docker(pair, 'compose', ...project, '-f', composeFile, ...args);
}

async function verifyRunning(pair) {
    for (const service of services) {
        const id = await compose(pair, 'ps', '-q', service);
        if (!/^[0-9a-f]{64}$/.test(id) ||
            await docker(pair, 'inspect', '-f', '{{.Image}}', id) !== pair[service]) throw Error('Image mismatch');
        const worker = service === 'sync-worker';
        const url = worker ? 'http://127.0.0.1:9090/health' : 'http://127.0.0.1:3000/login';
        await docker(pair, 'exec', id, 'node', '-e',
            'fetch(process.argv[1], {redirect:"error", signal:AbortSignal.timeout(5000)}).then(async r=>{' +
            'if(!r.ok) throw Error(); if(process.argv[2]==="sync-worker"){const h=await r.json();' +
            'if(h.status!=="ok" || !h.lastSync) throw Error()}}).catch(()=>process.exit(1))', url, service);
    }
}

async function activate(pair) {
    await compose(pair, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', ...services);
    for (let attempt = 0; attempt < 30; attempt++) {
        try { await verifyRunning(pair); return; }
        catch (err) {
            if (attempt === 29) throw err;
            await delay(1000);
        }
    }
}

async function switchPair(target) {
    const { current, previous } = state;
    console.log('switch', current.revision, '->', target.revision);
    try {
        await verifyImages(current);
        await verifyImages(target);
        // Current pair health can flap momentarily (e.g. worker lastSync
        // resets while a sync cycle fails/retries); retry like activate()
        // instead of blocking the switch on a single probe.
        let lastErr;
        for (let attempt = 0; attempt < 30; attempt++) {
            try { await verifyRunning(current); lastErr = null; break; }
            catch (err) { lastErr = err; await delay(1000); }
        }
        if (lastErr) throw lastErr;
    } catch (err) {
        console.log('switch blocked before activation:', err.message);
        save({ current, previous, status: 'blocked' });
        return;
    }
    try {
        await activate(target);
        save({ current: target, previous: current, status: 'success' });
        console.log('switch success, current', target.revision);
    } catch (err) {
        console.log('activation failed, restoring', current.revision + ':', err.message);
        try {
            await activate(current);
            save({ current, previous, status: 'restored' });
            console.log('switch restored, current', current.revision);
        } catch (restoreErr) {
            console.log('restore failed, blocked:', restoreErr.message);
            save({ current, previous, status: 'blocked' });
        }
    }
}

// Identitas skema = hash isi folder migrasi. Berubah hanya bila migrasi
// berubah, jadi UI bisa memperingatkan sebelum update yang menyentuh database.
function schemaId(tree) {
    const hash = createHash('sha256');
    const migrationsDir = tree + '/db/migrations';
    for (const name of readdirSync(migrationsDir).filter(n => n.endsWith('.sql')).sort()) {
        hash.update(name + '\0');
        hash.update(readFileSync(migrationsDir + '/' + name));
        hash.update('\0');
    }
    return 'mig-' + hash.digest('hex').slice(0, 16);
}

async function run(command, args, options = {}) {
    const { stdout } = await exec(command, args, {
        encoding: 'utf8', timeout: options.timeout ?? 120000, maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
}

function setPhase(phase) {
    save({ ...state, status: 'preparing', phase });
}

async function prepare() {
    const before = state.status;
    try {
        if (!repoDir.startsWith('/')) throw Error('KR_REPO_DIR belum dikonfigurasi di agent');
        setPhase('Mengambil versi terbaru dari GitHub…');
        if (existsSync(repoDir + '/.git')) {
            await run('git', ['-C', repoDir, 'fetch', '--prune', 'origin', releaseBranch]);
            await run('git', ['-C', repoDir, 'reset', '--hard', 'FETCH_HEAD']);
        } else {
            await run('git', ['clone', '--branch', releaseBranch, '--single-branch', repoUrl, repoDir],
                { timeout: 600000 });
        }
        const revision = await run('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
        if (!sha.test(revision)) throw Error('Commit tidak valid: ' + revision);
        if (revision === state.current.revision) {
            save({ ...state, status: 'idle', phase: null,
                message: 'Sudah versi terbaru (' + revision.slice(0, 12) + '). Tidak ada update.' });
            console.log('prepare: already current', revision);
            return;
        }
        const builtAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        const buildArgs = ['--build-arg', 'GIT_SHA=' + revision, '--build-arg', 'BUILD_TIME=' + builtAt];
        setPhase('Membangun image dashboard ' + revision.slice(0, 12) + '… (bisa beberapa menit)');
        await run('docker', ['build', ...buildArgs, '-t', 'kr-dashboard:' + revision, repoDir],
            { timeout: 1800000 });
        setPhase('Membangun image sync worker ' + revision.slice(0, 12) + '…');
        await run('docker', ['build', ...buildArgs, '-t', 'kr-worker:' + revision, repoDir + '/sync-worker'],
            { timeout: 1800000 });
        const pair = {
            revision,
            schema: schemaId(repoDir),
            dashboard: await run('docker', ['image', 'inspect', '-f', '{{.Id}}', 'kr-dashboard:' + revision]),
            'sync-worker': await run('docker', ['image', 'inspect', '-f', '{{.Id}}', 'kr-worker:' + revision]),
        };
        validate(pair);
        await verifyImages(pair);
        saveCandidate(pair);
        save({ ...state, status: 'idle', phase: null,
            message: 'Update ' + revision.slice(0, 12) + ' siap dipasang. Klik Update untuk memasangnya.' });
        console.log('prepare: candidate ready', revision, pair.schema);
    } catch (err) {
        const detail = String(err.stderr || err.message || err).trim().split('\n').slice(-3).join(' ');
        console.log('prepare failed:', detail);
        save({ ...state, status: before === 'preparing' ? 'idle' : before, phase: null,
            message: 'Menyiapkan update gagal: ' + detail.slice(0, 300) });
    }
}

// An interrupted switch needs reconciliation before any further changes.
// An interrupted prepare is safe: candidate.json only changes atomically
// after both images are built and verified.
if (state.status === 'running') save({ ...state, status: 'blocked' });
if (state.status === 'preparing') {
    save({ ...state, status: 'idle', phase: null,
        message: 'Penyiapan update terputus (agent restart). Klik Siapkan update lagi.' });
}

createServer(async (req, res) => {
    const reply = (code, extra = {}) => {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        if (code !== 200 && code !== 202) return res.end(JSON.stringify(extra));
        let next = null;
        try { next = candidate(); } catch { /* candidate rusak: tampilkan null, switch tetap terblokir */ }
        res.end(JSON.stringify({
            current: state.current.revision, previous: state.previous?.revision ?? null,
            candidate: next?.revision ?? null, status: state.status,
            phase: state.phase ?? null, message: state.message ?? null,
            candidateSchemaMismatch: next ? next.schema !== state.current.schema : false,
            prepareAvailable: repoDir.startsWith('/'),
            ...extra,
        }));
    };
    const supplied = Buffer.from(req.headers.authorization || '');
    const required = Buffer.from('Bearer ' + token);
    if (supplied.length !== required.length || !timingSafeEqual(supplied, required)) return reply(403);
    if (req.url !== '/release') return reply(404);
    try {
        if (req.method === 'GET') return reply(200);
        if (req.method !== 'POST') return reply(405);
        let body = '';
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 1024) return reply(413);
        }
        const { action, expected, target, acknowledgeSchema } = JSON.parse(body);
        if (state.current.revision !== expected ||
            ['running', 'blocked', 'preparing'].includes(state.status)) return reply(409);
        if (action === 'prepare') {
            if (!repoDir.startsWith('/')) return reply(409, { error: 'prepare_unavailable' });
            save({ ...state, status: 'preparing', phase: 'Memulai…', message: null });
            void prepare();
            return reply(202);
        }
        const next = candidate();
        const pair = action === 'update' ? next : action === 'rollback' ? state.previous : null;
        if (!pair || pair.revision !== target) return reply(409);
        if (pair.schema !== state.current.schema && acknowledgeSchema !== true) {
            return reply(409, { error: 'schema_mismatch' });
        }
        save({ ...state, status: 'running', phase: null, message: null });
        void switchPair(pair).catch(() => { state.status = 'blocked'; });
        reply(202);
    } catch {
        if (!res.headersSent) reply(400);
    }
}).listen(9173, process.env.KR_AGENT_BIND || '127.0.0.1');
