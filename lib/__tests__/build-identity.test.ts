import { afterEach, expect, it, vi } from 'vitest';
import { readBuildIdentity } from '../build-identity';

afterEach(() => { vi.unstubAllEnvs(); });

it('reads only runtime revision and build time, including after a version change', () => {
    vi.stubEnv('KR_BUILD_SHA', 'unknown');
    vi.stubEnv('KR_BUILD_TIME', undefined);
    expect(readBuildIdentity()).toEqual({ revision: null, builtAt: null });
    const revision = 'a'.repeat(40);
    const builtAt = '2026-12-28T18:00:00Z';
    vi.stubEnv('KR_BUILD_SHA', revision);
    vi.stubEnv('KR_BUILD_TIME', builtAt);
    expect(readBuildIdentity()).toEqual({ revision, builtAt });
});

it('rejects invalid metadata independently', () => {
    vi.stubEnv('KR_BUILD_SHA', 'invalid');
    vi.stubEnv('KR_BUILD_TIME', '2026-02-30T12:00:00Z');
    expect(readBuildIdentity()).toEqual({ revision: null, builtAt: null });
    vi.stubEnv('KR_BUILD_SHA', 'b'.repeat(40));
    expect(readBuildIdentity().revision).toBe('b'.repeat(40));
});
