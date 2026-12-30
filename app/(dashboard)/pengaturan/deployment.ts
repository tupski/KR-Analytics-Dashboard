'use server';

import { isSuperAdmin } from '@/lib/supabase/auth';

type Release = {
    current: string;
    previous: string | null;
    candidate: string | null;
    status: string;
    phase?: string | null;
    message?: string | null;
    candidateSchemaMismatch?: boolean;
    prepareAvailable?: boolean;
};

// Kegagalan menghubungi agent dikembalikan sebagai nilai, bukan throw:
// pesan error server action disanitasi Next.js di production, sehingga UI
// hanya akan melihat error generik. Sebabnya harus sampai ke operator.
export type ReleaseError = { error: string };

export type LatestRelease = {
    revision: string;
    message: string;
    committedAt: string;
} | null;

// Bound the whole action, including the super-admin check, so a hung auth
// lookup or agent request surfaces as a retryable error in the UI instead
// of leaving the release panel stuck on its loading state forever.
const ACTION_TIMEOUT_MS = 10_000;

async function deploymentInner(
    action: string,
    expected: string,
    target: string,
    acknowledgeSchema: boolean,
): Promise<Release | ReleaseError | null> {
    if (!await isSuperAdmin()) throw new Error('Akses ditolak');
    const endpoint = process.env.KR_DEPLOY_AGENT;
    const token = process.env.KR_DEPLOY_TOKEN;
    if (!endpoint || !token) return null;
    if (!['status', 'prepare', 'update', 'rollback'].includes(action)) throw new Error('Aksi tidak valid');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let response: Response;
    try {
        response = await fetch(new URL('/release', endpoint), {
            method: action === 'status' ? 'GET' : 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: action === 'status' ? undefined : JSON.stringify({ action, expected, target, acknowledgeSchema }),
            redirect: 'error',
            cache: 'no-store',
            signal: controller.signal,
        });
    } catch (cause) {
        return { error: describeAgentFailure(endpoint, cause) };
    } finally {
        clearTimeout(timer);
    }
    if (!response.ok) {
        return { error: 'Release agent menjawab HTTP ' + response.status
            + (response.status === 401 ? ' (token tidak cocok; jalankan ulang ops/activate.sh)' : '')
            + ' dari ' + endpoint + '.' };
    }
    return await response.json() as Release;
}

function describeAgentFailure(endpoint: string, cause: unknown): string {
    const err = cause as { name?: string; cause?: { code?: string } };
    const code = err?.cause?.code;
    if (err?.name === 'AbortError' || code === 'UND_ERR_CONNECT_TIMEOUT') {
        return 'Release agent di ' + endpoint + ' tidak menjawab dalam 5 detik. '
            + 'Periksa agent aktif (systemctl status kr-release-agent) dan alamat bind-nya.';
    }
    if (code === 'ECONNREFUSED') {
        return 'Koneksi ke release agent di ' + endpoint + ' ditolak. Agent mungkin '
            + 'bind ke alamat lain atau belum jalan; jalankan ulang ops/activate.sh.';
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        return 'Hostname release agent di ' + endpoint + ' tidak bisa di-resolve dari '
            + 'container dashboard. KR_DEPLOY_AGENT harus IP gateway network compose.';
    }
    return 'Gagal menghubungi release agent di ' + endpoint
        + (code ? ' (' + code + ')' : '') + '.';
}

export async function deployment(
    action: string = 'status',
    expected = '',
    target = '',
    acknowledgeSchema = false,
) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            deploymentInner(action, expected, target, acknowledgeSchema),
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error('Status rilis tidak selesai dalam 10 detik (cek login/agent lambat)')),
                    ACTION_TIMEOUT_MS,
                );
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

// Indikator "update tersedia": commit terbaru branch rilis di GitHub.
// Hanya membaca; tidak pernah memasang apa pun. Gagal memeriksa (offline,
// repo jadi private, rate limit) mengembalikan null agar panel tetap jalan.
let latestCache: { at: number; value: LatestRelease } | null = null;
const LATEST_CACHE_MS = 5 * 60_000;

export async function checkLatestRelease(): Promise<LatestRelease> {
    // Bound the whole action including the auth lookup, like deployment():
    // a hung lookup must not occupy the server-action queue indefinitely.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            checkLatestReleaseInner(),
            new Promise<LatestRelease>(resolve => {
                timer = setTimeout(() => resolve(null), 6000);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function checkLatestReleaseInner(): Promise<LatestRelease> {
    if (!await isSuperAdmin()) throw new Error('Akses ditolak');
    const cacheTtl = latestCache?.value ? LATEST_CACHE_MS : 30_000;
    if (latestCache && Date.now() - latestCache.at < cacheTtl) return latestCache.value;
    const repo = process.env.KR_UPDATE_REPO || 'tupski/KR-Analytics-Dashboard';
    const branch = process.env.KR_UPDATE_BRANCH || 'feature/local-analytics-db';
    let value: LatestRelease = null;
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && /^[A-Za-z0-9._/-]+$/.test(branch)) {
        try {
            const response = await fetch(
                'https://api.github.com/repos/' + repo + '/commits/' + encodeURIComponent(branch),
                {
                    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'kr-analytics-dashboard' },
                    cache: 'no-store',
                    signal: AbortSignal.timeout(4000),
                },
            );
            if (response.ok) {
                const data = await response.json() as {
                    sha?: string;
                    commit?: { message?: string; committer?: { date?: string } };
                };
                if (data.sha && /^[a-f0-9]{40}$/.test(data.sha)) {
                    value = {
                        revision: data.sha,
                        message: (data.commit?.message || '').split('\n')[0].slice(0, 120),
                        committedAt: data.commit?.committer?.date || '',
                    };
                }
            }
        } catch {
            value = null;
        }
    }
    latestCache = { at: Date.now(), value };
    return value;
}
