// Separate operator process. Only an operator can stage image IDs and the Compose file.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);

const { KR_DEPLOY_TOKEN: token, KR_RELEASE_DIR: dir } = process.env;
if (!token || token.length < 32 || !dir?.startsWith('/')) throw Error('Missing agent configuration');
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
    return docker(pair, 'compose', '-f', dir + '/compose.yml', ...args);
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
        await verifyRunning(current);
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

// An interrupted switch needs reconciliation before any further changes.
if (state.status === 'running') save({ ...state, status: 'blocked' });

createServer(async (req, res) => {
    const reply = code => {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(code === 200 || code === 202 ? {
            current: state.current.revision, previous: state.previous?.revision ?? null,
            candidate: candidate()?.revision ?? null, status: state.status,
        } : {}));
    };
    const supplied = Buffer.from(req.headers.authorization || '');
    const required = Buffer.from('Bearer ' + token);
    if (supplied.length !== required.length || !timingSafeEqual(supplied, required)) return reply(403);
    if (req.url !== '/release') return reply(404);
    try {
        const next = candidate();
        if (req.method === 'GET') return reply(200);
        if (req.method !== 'POST') return reply(405);
        let body = '';
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 1024) return reply(413);
        }
        const { action, expected, target } = JSON.parse(body);
        const pair = action === 'update' ? next : action === 'rollback' ? state.previous : null;
        if (!pair || pair.revision !== target || state.current.revision !== expected ||
            pair.schema !== state.current.schema || ['running', 'blocked'].includes(state.status)) return reply(409);
        save({ ...state, status: 'running' });
        void switchPair(pair).catch(() => { state.status = 'blocked'; });
        reply(202);
    } catch {
        if (!res.headersSent) reply(400);
    }
}).listen(9173, process.env.KR_AGENT_BIND || '127.0.0.1');
