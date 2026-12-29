import ReleaseControls from './ReleaseControls';
import type { BuildIdentity } from '@/lib/build-identity';

export default function DeploymentPanel({ build }: { build?: BuildIdentity }) {
    return (
        <section aria-labelledby="version-heading" className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 id="version-heading" className="text-lg font-semibold text-gray-900">Versi &amp; Deployment</h2>
            <p className="mt-1 text-sm text-gray-600">
                Versi yang sedang terpasang dan melayani halaman ini. Update tidak pernah terpasang
                otomatis — selalu menunggu klik super_admin di bawah.
            </p>
            <dl className="mt-5 divide-y divide-gray-100 text-sm">
                <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-gray-600">Commit terpasang</dt>
                    <dd className="min-w-0 text-gray-900">
                        {build?.revision ? <code className="break-all">{build.revision}</code>
                            : 'Belum tersedia (image dibangun tanpa identitas versi; lihat ops/README.md)'}
                    </dd>
                </div>
                <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-gray-600">Waktu build</dt>
                    <dd>{build?.builtAt ? (
                        <time dateTime={build.builtAt}>
                            {new Intl.DateTimeFormat('id-ID', {
                                dateStyle: 'long', timeStyle: 'medium', timeZone: 'Asia/Jakarta',
                            }).format(new Date(build.builtAt))} WIB
                        </time>
                    ) : 'Belum tersedia'}</dd>
                </div>
                <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-gray-600">Dashboard + worker</dt>
                    <dd>Selalu diganti sebagai pasangan image dari commit yang sama; identitas worker
                        diperiksa layanan deployment saat pergantian versi.</dd>
                </div>
            </dl>
            <ReleaseControls revision={build?.revision} />
        </section>
    );
}
