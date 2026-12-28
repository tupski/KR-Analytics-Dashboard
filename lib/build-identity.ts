export interface BuildIdentity {
    revision: string | null;
    builtAt: string | null;
}

// Only pass validated image metadata across the server/client boundary.
export function readBuildIdentity(): BuildIdentity {
    const revision = process.env.KR_BUILD_SHA ?? '';
    const time = process.env.KR_BUILD_TIME ?? '';
    const validTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(time)
        && Number.isFinite(Date.parse(time))
        && new Date(time).toISOString() === time.replace('Z', '.000Z');

    return {
        revision: /^[a-f0-9]{40}$/i.test(revision) ? revision : null,
        builtAt: validTime ? time : null,
    };
}
