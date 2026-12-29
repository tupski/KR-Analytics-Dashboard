import { expect, it } from 'vitest';
import { isHttpsRequest } from '@/lib/https-request';

function request(url: string, forwardedProto?: string) {
    const headers = new Headers();
    if (forwardedProto) headers.set('x-forwarded-proto', forwardedProto);
    return { headers, nextUrl: new URL(url) };
}

it('detects direct https and http requests', () => {
    expect(isHttpsRequest(request('https://dashboard.example/pengaturan'))).toBe(true);
    // CI fixture / internal deployment: plain http must not be upgraded.
    expect(isHttpsRequest(request('http://dashboard:3000/pengaturan'))).toBe(false);
});

it('trusts the first x-forwarded-proto value from the proxy', () => {
    expect(isHttpsRequest(request('http://127.0.0.1:3000/', 'https'))).toBe(true);
    expect(isHttpsRequest(request('http://127.0.0.1:3000/', 'https, http'))).toBe(true);
    expect(isHttpsRequest(request('https://dashboard.example/', 'http'))).toBe(false);
});
