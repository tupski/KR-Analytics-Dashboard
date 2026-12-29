import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { isHttpsRequest } from '@/lib/https-request';

/**
 * Set anti-cache headers on a NextResponse.
 * Prevents Cloudflare / proxy / browser from caching HTML, RSC, or server action responses.
 */
function setNoCacheHeaders(response: NextResponse): void {
    response.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate, proxy-revalidate');
    response.headers.set('Pragma', 'no-cache');
    response.headers.set('Expires', '0');
}

/**
 * Shortcut: create a redirect with anti-cache headers.
 */
function redirectWithNoCache(url: URL): NextResponse {
    const response = NextResponse.redirect(url);
    setNoCacheHeaders(response);
    return response;
}

/**
 * Add CSP upgrade-insecure-requests only on https responses. The static CSP
 * in next.config.js deliberately omits it: on a plain-http origin (CI
 * fixture, internal deployment) the directive rewrites asset URLs to https
 * where nothing listens and the page never hydrates. Browsers enforce every
 * CSP header present, so this directive-only header composes with the main
 * policy from next.config.js.
 */
function applyUpgradeInsecureRequests(request: NextRequest, response: NextResponse): void {
    if (isHttpsRequest(request)) {
        response.headers.set('Content-Security-Policy', 'upgrade-insecure-requests');
    }
}

/**
 * Middleware untuk auth protection.
 * - Redirect ke /login jika belum auth
 * - Check role super_admin untuk akses dashboard
 * - Allow public access ke /login
 * - Set anti-cache headers on ALL responses
 */
export async function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl;

    // Allow public access to login page (handles /login?redirect=%2Fdashboard)
    if (pathname === '/login') {
        const response = NextResponse.next();
        setNoCacheHeaders(response);
        applyUpgradeInsecureRequests(request, response);
        return response;
    }

    // Allow public access to auth API routes (login, etc.) and debug endpoints
    // Skipping auth here prevents infinite redirect loop when login API is called
    if (pathname.startsWith('/api/auth/') || pathname.startsWith('/api/debug/')) {
        const response = NextResponse.next();
        setNoCacheHeaders(response);
        return response;
    }

    // Create response object
    let response = NextResponse.next({
        request: {
            headers: request.headers,
        },
    });
    setNoCacheHeaders(response);

    // Create Supabase client with cookie handling
    const supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
            auth: {
                autoRefreshToken: false,
            },
            cookies: {
                getAll() {
                    return request.cookies.getAll();
                },
                setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
                    cookiesToSet.forEach(({ name, value, options }) => {
                        request.cookies.set(name, value);
                        response.cookies.set(name, value, options);
                    });
                },
            },
        },
    );

    // Try to refresh session if exists
    try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
            // Skip refresh if token still fresh (> 60s remaining)
            const now = Math.floor(Date.now() / 1000);
            if (!session.expires_at || session.expires_at <= now + 60) {
                const { error: refreshError } = await supabase.auth.refreshSession();
                if (refreshError) {
                    console.error('Session refresh failed:', refreshError);
                    const loginUrl = new URL('/login', request.url);
                    loginUrl.searchParams.set('redirect', pathname);
                    loginUrl.searchParams.set('error', 'session_expired');
                    const redirectResponse = redirectWithNoCache(loginUrl);

                    // Clear all Supabase auth cookies
                    const cookiesToClear = request.cookies.getAll().filter(cookie =>
                        cookie.name.startsWith('sb-') || cookie.name.includes('auth-token')
                    );
                    cookiesToClear.forEach(cookie => {
                        redirectResponse.cookies.delete(cookie.name);
                    });

                    return redirectResponse;
                }
            }
        }
    } catch (refreshError) {
        // If refresh fails, clear cookies and redirect to login
        console.error('Session refresh failed:', refreshError);
        const loginUrl = new URL('/login', request.url);
        loginUrl.searchParams.set('redirect', pathname);
        loginUrl.searchParams.set('error', 'session_expired');
        const redirectResponse = redirectWithNoCache(loginUrl);

        // Clear all Supabase auth cookies
        const cookiesToClear = request.cookies.getAll().filter(cookie =>
            cookie.name.startsWith('sb-') || cookie.name.includes('auth-token')
        );
        cookiesToClear.forEach(cookie => {
            redirectResponse.cookies.delete(cookie.name);
        });

        return redirectResponse;
    }

    // Get user (secure - authenticates with Supabase Auth server)
    const { data: { user }, error } = await supabase.auth.getUser();

    // Not authenticated → redirect to login
    if (error || !user) {
        // Clear invalid cookies before redirecting
        const loginUrl = new URL('/login', request.url);
        loginUrl.searchParams.set('redirect', pathname);
        const redirectResponse = redirectWithNoCache(loginUrl);

        // Clear all Supabase auth cookies
        const cookiesToClear = request.cookies.getAll().filter(cookie =>
            cookie.name.startsWith('sb-') || cookie.name.includes('auth-token')
        );
        cookiesToClear.forEach(cookie => {
            redirectResponse.cookies.delete(cookie.name);
        });

        return redirectResponse;
    }

    // Check role for protected routes
    // Use service role client to bypass RLS
    const adminSupabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!,
        {
            cookies: {
                getAll() {
                    return request.cookies.getAll();
                },
                setAll() {
                    // No-op for service role client
                },
            },
        },
    );

    const { data: roleData } = await adminSupabase
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .limit(1)
        .single();

    const role = roleData?.role;

    // Not super_admin → logout and redirect to login with error
    if (role !== 'super_admin') {
        await supabase.auth.signOut();
        const loginUrl = new URL('/login', request.url);
        loginUrl.searchParams.set('error', 'unauthorized');
        const redirectResponse = redirectWithNoCache(loginUrl);

        // Clear all Supabase auth cookies
        const cookiesToClear = request.cookies.getAll().filter(cookie =>
            cookie.name.startsWith('sb-') || cookie.name.includes('auth-token')
        );
        cookiesToClear.forEach(cookie => {
            redirectResponse.cookies.delete(cookie.name);
        });

        return redirectResponse;
    }

    applyUpgradeInsecureRequests(request, response);
    return response;
}

export const config = {
    matcher: [
        /*
         * Match all request paths except:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         * - public files (public folder)
         * - /api/auth/* (auth API routes: login, register, etc.)
         * - /api/debug/* (debug endpoints)
         * (/login intentionally matches: the handler returns early for it,
         * and it still needs the https-only CSP upgrade directive.)
         */
        '/((?!_next/static|_next/image|favicon.ico|api/auth/|api/debug/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
};
