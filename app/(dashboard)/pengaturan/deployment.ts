'use server';

import { isSuperAdmin } from '@/lib/supabase/auth';

type Release = {
    current: string;
    previous: string | null;
    candidate: string | null;
    status: string;
};

// Bound the whole action, including the super-admin check, so a hung auth
// lookup or agent request surfaces as a retryable error in the UI instead
// of leaving the release panel stuck on its loading state forever.
const ACTION_TIMEOUT_MS = 10_000;

async function deploymentInner(action: string, expected: string, target: string): Promise<Release | null> {
    if (!await isSuperAdmin()) throw new Error('Akses ditolak');
    const endpoint = process.env.KR_DEPLOY_AGENT;
    const token = process.env.KR_DEPLOY_TOKEN;
    if (!endpoint || !token) return null;
    if (!['status', 'update', 'rollback'].includes(action)) throw new Error('Aksi tidak valid');
    const response = await fetch(new URL('/release', endpoint), {
        method: action === 'status' ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: action === 'status' ? undefined : JSON.stringify({ action, expected, target }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('Periksa kembali status rilis');
    return await response.json() as Release;
}

export async function deployment(action: string = 'status', expected = '', target = '') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            deploymentInner(action, expected, target),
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
