'use client';

import { useCallback, useEffect, useState } from 'react';
import { deployment } from '@/app/(dashboard)/pengaturan/deployment';

type Release = Awaited<ReturnType<typeof deployment>>;

// If the server action request itself never settles (network stall, dashboard
// restarting mid-request), fall into the retryable error state instead of
// showing the loading message forever.
function withTimeout<T>(promise: Promise<T>, ms = 12_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
        promise,
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

export default function ReleaseControls({ revision }: { revision?: string | null }) {
    const [data, setData] = useState<Release>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const refresh = useCallback(async () => {
        try {
            setData(await withTimeout(deployment()));
            setError(false);
        } catch {
            setError(true);
        }
    }, []);

    useEffect(() => { void refresh(); }, [refresh]);
    useEffect(() => {
        if (data?.status !== 'running' && !error) return;
        const timer = setInterval(refresh, 5000);
        return () => clearInterval(timer);
    }, [data?.status, error, refresh]);

    if (!data) return <p role="status" className="pt-4 text-sm text-gray-600">
        {error ? 'Status rilis gagal dimuat. Mencoba lagi…' : data === null
            ? 'Layanan deployment belum dikonfigurasi.' : 'Memuat versi…'}
    </p>;

    const locked = busy || error || data.status === 'running' || data.status === 'blocked'
        || revision !== data.current;
    async function request(action: 'update' | 'rollback', target: string) {
        if (!data || locked || !window.confirm(
            (action === 'update' ? 'Update' : 'Rollback') +
            ' dashboard dan worker ke ' + target + '? Halaman mungkin terputus sebentar.'
        )) return;
        setBusy(true);
        try {
            setData(await withTimeout(deployment(action, data.current, target)));
        } catch {
            setError(true);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-3 border-t pt-4 text-sm">
            <p role="status">{error ? 'Memeriksa ulang status rilis…' : ({
                idle: 'Siap', running: 'Pergantian versi berlangsung…',
                restored: 'Pergantian gagal. Versi awal berhasil dipulihkan.',
                blocked: 'Perlu pemeriksaan operator.', success: 'Pergantian berhasil.',
            } as Record<string, string>)[data.status]}</p>
            {revision !== data.current && <p>Muat ulang halaman untuk mencocokkan versi dashboard.</p>}
            {(['update', 'rollback'] as const).map(action => {
                const target = action === 'update' ? data.candidate : data.previous;
                return (
                    <div key={action} className="flex flex-wrap items-center justify-between gap-2">
                        <span>{action === 'update' ? 'Rilis tersedia' : 'Versi sebelumnya'} · <code>{target?.slice(0, 12) || '—'}</code></span>
                        <button type="button" disabled={locked || !target}
                            className="rounded-lg border px-4 py-2 font-medium text-blue-700 disabled:opacity-50"
                            onClick={() => target && request(action, target)}>
                            {action === 'update' ? 'Update' : 'Rollback'}
                        </button>
                    </div>
                );
            })}
        </div>
    );
}
