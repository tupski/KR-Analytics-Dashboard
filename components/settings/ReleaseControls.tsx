'use client';

import { useCallback, useEffect, useState } from 'react';
import { checkLatestRelease, deployment, type LatestRelease } from '@/app/(dashboard)/pengaturan/deployment';

type DeploymentResult = Awaited<ReturnType<typeof deployment>>;
type Release = Exclude<DeploymentResult, { error: string } | null>;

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

const short = (revision?: string | null) => revision ? revision.slice(0, 12) : '—';

export default function ReleaseControls({ revision }: { revision?: string | null }) {
    const [data, setData] = useState<Release | null | undefined>();
    const [latest, setLatest] = useState<LatestRelease | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | false>(false);
    const [ackSchema, setAckSchema] = useState(false);
    const refresh = useCallback(async () => {
        try {
            const result = await withTimeout(deployment());
            if (result && 'error' in result) {
                setError(result.error);
            } else {
                setData(result);
                setError(false);
            }
        } catch (cause) {
            setError(cause instanceof Error && cause.message !== 'timeout'
                ? cause.message
                : 'Status rilis tidak selesai dimuat (timeout).');
        }
    }, []);
    const refreshLatest = useCallback(async () => {
        try {
            setLatest(await withTimeout(checkLatestRelease()));
        } catch {
            setLatest(null);
        }
    }, []);

    // Server actions queue sequentially per client. Dispatching the GitHub
    // indicator check alongside the release status lets a slow/offline
    // GitHub lookup sit in front of the status action, leaving the panel
    // (and its Update/Rollback buttons) stuck on loading. Load the release
    // status first; the indicator is informational and can follow.
    useEffect(() => {
        void (async () => { await refresh(); void refreshLatest(); })();
    }, [refresh, refreshLatest]);
    useEffect(() => {
        if (data?.status !== 'running' && data?.status !== 'preparing' && !error) return;
        const timer = setInterval(refresh, 5000);
        return () => clearInterval(timer);
    }, [data?.status, error, refresh]);

    if (!data) return <p role="status" className="pt-4 text-sm text-gray-600">
        {error ? 'Status rilis gagal dimuat: ' + error + ' Mencoba lagi tiap 5 detik…' : data === null
            ? 'Layanan deployment belum aktif di server ini. Versi terpasang di atas tetap berlaku; '
                + 'untuk mengaktifkan tombol Update/Rollback, jalankan aktivasi sekali jalan di ops/README.md.'
            : 'Memuat versi…'}
    </p>;

    const working = data.status === 'running' || data.status === 'preparing';
    const locked = busy || Boolean(error) || working || data.status === 'blocked'
        || revision !== data.current;
    const updateAvailable = latest !== undefined && latest !== null && latest.revision !== data.current;
    const candidateReady = Boolean(data.candidate);
    const needsPrepare = updateAvailable && data.candidate !== latest?.revision;

    async function request(action: 'prepare' | 'update' | 'rollback', target = '') {
        if (!data || locked) return;
        const confirmText = action === 'prepare'
            ? 'Siapkan update ' + short(latest?.revision) + '? Server akan mengambil versi terbaru dan '
                + 'membangunnya di latar belakang. Dashboard yang berjalan tidak diganti sampai Anda klik Update.'
            : (action === 'update' ? 'Update' : 'Rollback') +
                ' dashboard dan worker ke ' + target + '? Halaman mungkin terputus sebentar.';
        if (!window.confirm(confirmText)) return;
        setBusy(true);
        try {
            const result = await withTimeout(deployment(
                action, data.current, target,
                action === 'update' && Boolean(data.candidateSchemaMismatch) && ackSchema,
            ));
            if (result && 'error' in result) {
                setError(result.error);
            } else if (result) {
                setData(result);
                setError(false);
            }
        } catch (cause) {
            setError(cause instanceof Error && cause.message !== 'timeout'
                ? cause.message
                : 'Permintaan ke release agent timeout.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-3 border-t pt-4 text-sm">
            <p role="status">{error ? 'Status rilis bermasalah: ' + error + ' Memeriksa ulang…' : ({
                idle: 'Siap', running: 'Pergantian versi berlangsung…',
                preparing: data.phase || 'Menyiapkan update…',
                restored: 'Pergantian gagal. Versi awal berhasil dipulihkan.',
                blocked: 'Perlu pemeriksaan operator.', success: 'Pergantian berhasil.',
            } as Record<string, string>)[data.status] || data.status}</p>
            {data.message && !working && <p className="text-gray-600">{data.message}</p>}
            {revision !== data.current && <p>Muat ulang halaman untuk mencocokkan versi dashboard.</p>}

            <div className="rounded-lg bg-gray-50 p-3">
                {latest === undefined && <p>Memeriksa update di GitHub…</p>}
                {latest === null && (
                    <p>Tidak bisa memeriksa update ke GitHub saat ini. Tombol Siapkan update tetap bisa dipakai.</p>
                )}
                {latest && !updateAvailable && (
                    <p><span className="font-medium text-green-700">Sudah versi terbaru</span>
                        {' '}· <code>{short(latest.revision)}</code></p>
                )}
                {latest && updateAvailable && (
                    <p>
                        <span className="font-medium text-amber-700">Update tersedia</span>
                        {' '}· <code>{short(latest.revision)}</code>
                        {latest.message && <> — {latest.message}</>}
                        {latest.committedAt && (
                            <> ({new Intl.DateTimeFormat('id-ID', {
                                dateStyle: 'medium', timeZone: 'Asia/Jakarta',
                            }).format(new Date(latest.committedAt))})</>
                        )}
                    </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={busy}
                        className="rounded-lg border px-4 py-2 font-medium text-blue-700 disabled:opacity-50"
                        onClick={() => { void (async () => { await refresh(); void refreshLatest(); })(); }}>
                        Periksa update
                    </button>
                    <button type="button"
                        disabled={locked || !data.prepareAvailable || (latest !== null && latest !== undefined && !needsPrepare)}
                        className="rounded-lg border px-4 py-2 font-medium text-blue-700 disabled:opacity-50"
                        onClick={() => request('prepare')}>
                        Siapkan update
                    </button>
                </div>
                {!data.prepareAvailable && (
                    <p className="mt-2 text-gray-600">
                        Agent di server belum dikonfigurasi untuk menyiapkan update otomatis
                        (KR_REPO_DIR kosong). Lihat ops/README.md.
                    </p>
                )}
                <p className="mt-2 text-gray-600">
                    Alurnya: Periksa update → Siapkan update (server membangun versi baru, dashboard lama
                    tetap jalan) → Update (memasang versi baru). Tidak ada yang terpasang otomatis.
                </p>
            </div>

            {candidateReady && data.candidateSchemaMismatch && (
                <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-900">
                    <input type="checkbox" className="mt-1" checked={ackSchema}
                        onChange={event => setAckSchema(event.target.checked)} />
                    <span>
                        Update ini mengubah struktur database (migrasi baru akan dijalankan saat dashboard
                        versi baru start). Rollback tetap tersedia, tetapi perubahan database tidak ikut
                        dibatalkan. Saya paham dan ingin melanjutkan.
                    </span>
                </label>
            )}

            {(['update', 'rollback'] as const).map(action => {
                const target = action === 'update' ? data.candidate : data.previous;
                const schemaBlocked = action === 'update' && Boolean(data.candidateSchemaMismatch) && !ackSchema;
                return (
                    <div key={action} className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                            {action === 'update'
                                ? (target ? 'Update siap dipasang' : 'Belum ada update yang disiapkan')
                                : 'Versi sebelumnya (rollback)'}
                            {' '}· <code>{short(target)}</code>
                        </span>
                        <button type="button" disabled={locked || !target || schemaBlocked}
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
