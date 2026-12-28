import { afterEach, expect, it, vi } from 'vitest';
import { isSuperAdmin } from '@/lib/supabase/auth';
import { deployment } from '@/app/(dashboard)/pengaturan/deployment';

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
        action: 'rollback', expected: 'current', target: 'previous',
    }));
});
