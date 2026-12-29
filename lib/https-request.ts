/**
 * True when the browser-facing request is https, directly or via a proxy
 * that sets x-forwarded-proto (Cloudflare / reverse proxy in production).
 *
 * Used by middleware to scope CSP upgrade-insecure-requests to https
 * responses only; on a plain-http origin that directive rewrites asset
 * URLs to https where nothing listens and the page never hydrates.
 */
export function isHttpsRequest(request: {
    headers: Headers;
    nextUrl: URL;
}): boolean {
    const forwarded = request.headers.get('x-forwarded-proto');
    const proto = forwarded
        ? forwarded.split(',')[0].trim().toLowerCase()
        : request.nextUrl.protocol.replace(':', '').toLowerCase();
    return proto === 'https';
}
