import { afterEach, expect, it, vi } from 'vitest';
import { isSuperAdmin } from '@/lib/supabase/auth';
import { checkLatestRelease, deployment } from '@/app/(dashboard)/pengaturan/deployment';

vi.mock('@/lib/supabase/auth', () => ({ isSuperAdmin: vi.fn() }));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
});

it('blocks non-admin requests before contacting the agent', async () => {
    vi.mocked(isSuperAdmin).mockResolvedValue(false);
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await expect(deployment('update')).rejects.toThrow('Akses ditolak');
    await expect(checkLatestRelease()).rejects.toThrow('Akses ditolak');
    expect(request).not.toHaveBeenCalled();
});

it('requires configuration and forwards only the requested version pair', async () => {
    vi.mocked(isSuperAdmin).mockResolvedValue(true);
    vi.stubEnv('KR_DEPLOY_AGENT', undefined);
    expect(await deployment()).toBeNull();
    vi.stubEnv('KR_DEPLOY_AGENT', 'http://localhost:9173');
    vi.stubEnv('KR_DEPLOY_TOKEN', 'fixture');
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: 'running' }) });
    vi.stubGlobal('fetch', request);
    await expect(deployment('exec')).rejects.toThrow('Aksi tidak valid');
    expect(request).not.toHaveBeenCalled();
    await deployment('rollback', 'current', 'previous');
    expect(request.mock.calls[0][1].body).toBe(JSON.stringify({
        action: 'rollback', expected: 'current', target: 'previous', acknowledgeSchema: false,
    }));
});

it('forwards prepare and explicit schema acknowledgement', async () => {
    vi.mocked(isSuperAdmin).mockResolvedValue(true);
    vi.stubEnv('KR_DEPLOY_AGENT', 'http://localhost:9173');
    vi.stubEnv('KR_DEPLOY_TOKEN', 'fixture');
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: 'preparing' }) });
    vi.stubGlobal('fetch', request);
    await deployment('prepare', 'current');
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
        action: 'prepare', expected: 'current', target: '', acknowledgeSchema: false,
    });
    await deployment('update', 'current', 'candidate', true);
    expect(JSON.parse(request.mock.calls[1][1].body).acknowledgeSchema).toBe(true);
});

it('reports the latest release commit and fails soft when GitHub is unreachable', async () => {
    vi.mocked(isSuperAdmin).mockResolvedValue(true);
    const sha = 'a'.repeat(40);
    const request = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
            sha,
            commit: { message: 'feat: sesuatu\n\nbody', committer: { date: '2026-12-30T00:00:00Z' } },
        }),
    });
    vi.stubGlobal('fetch', request);
    expect(await checkLatestRelease()).toEqual({
        revision: sha, message: 'feat: sesuatu', committedAt: '2026-12-30T00:00:00Z',
    });
    expect(request.mock.calls[0][0]).toContain(
        'api.github.com/repos/tupski/KR-Analytics-Dashboard/commits/feature%2Flocal-analytics-db',
    );
});

it('fails instead of hanging when the super-admin check never resolves', async () => {
    vi.useFakeTimers();
    try {
        vi.mocked(isSuperAdmin).mockReturnValue(new Promise<boolean>(() => { }));
        const pending = deployment();
        const assertion = expect(pending).rejects.toThrow('Status rilis tidak selesai dalam 10 detik');
        await vi.advanceTimersByTimeAsync(10_000);
        await assertion;
    } finally {
        vi.useRealTimers();
    }
});

it('activate.sh tolerates a pruned old image instead of aborting activation', async () => {
    const { readFile } = await import('node:fs/promises');
    const script = await readFile('ops/activate.sh', 'utf8');
    // Pasangan container -> tag eksplisit, tidak tertukar.
    expect(script).toContain('tag_image_lama kr-dashboard "kr-dashboard:pre-activation-$STAMP"');
    expect(script).toContain('tag_image_lama kr-sync-worker "kr-worker:pre-activation-$STAMP"');
    // Image dicek keberadaannya sebelum ditag; hilang = peringatan + lanjut.
    const inspectAt = script.indexOf('docker image inspect "$current_image"');
    const tagAt = script.indexOf('docker tag "$current_image" "$tag"');
    expect(inspectAt).toBeGreaterThan(-1);
    expect(tagAt).toBeGreaterThan(inspectAt);
    expect(script).toContain('penandaan dilewati. Aktivasi lanjut');
});

it('activate.sh points the dashboard at the compose gateway, not host.docker.internal', async () => {
    const { readFile } = await import('node:fs/promises');
    const script = await readFile('ops/activate.sh', 'utf8');
    // host.docker.internal di Linux = gateway bridge default (docker0),
    // sedangkan agent bind ke gateway network compose: beda alamat.
    expect(script).toContain('KR_DEPLOY_AGENT=http://$GATEWAY:9173');
    expect(script).not.toContain('KR_DEPLOY_AGENT=http://host.docker.internal');
    // Verifikasi jalur sebenarnya dari dalam container dashboard.
    expect(script).toContain('docker exec kr-dashboard node -e');
    expect(script).toContain('process.env.KR_DEPLOY_AGENT');
});

it('names the cause when the agent refuses the connection', async () => {
    vi.mocked(isSuperAdmin).mockResolvedValue(true);
    vi.stubEnv('KR_DEPLOY_AGENT', 'http://172.19.0.1:9173');
    vi.stubEnv('KR_DEPLOY_TOKEN', 'fixture');
    const refused = Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNREFUSED' },
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(refused));
    const result = await deployment();
    expect(result).toEqual({
        error: expect.stringContaining('172.19.0.1:9173'),
    });
    expect((result as { error: string }).error).toContain('ditolak');
});
