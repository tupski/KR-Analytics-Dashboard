'use server';

import { isSuperAdmin } from '@/lib/supabase/auth';

export async function deployment(action: string = 'status', expected = '', target = '') {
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
    return await response.json() as {
        current: string;
        previous: string | null;
        candidate: string | null;
        status: string;
    };
}
