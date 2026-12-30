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
): Promise<Release | null> {
    if (!await isSuperAdmin()) throw new Error('Akses ditolak');
    const endpoint = process.env.KR_DEPLOY_AGENT;
    const token = process.env.KR_DEPLOY_TOKEN;
    if (!endpoint || !token) return null;
    if (!['status', 'prepare', 'update', 'rollback'].includes(action)) throw new Error('Aksi tidak valid');
    const response = await fetch(new URL('/release', endpoint), {
        method: action === 'status' ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: action === 'status' ? undefined : JSON.stringify({ action, expected, target, acknowledgeSchema }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('Periksa kembali status rilis');
    return await response.json() as Release;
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
                    () => reject(new Error('Periksa kembali status rilis')),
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
