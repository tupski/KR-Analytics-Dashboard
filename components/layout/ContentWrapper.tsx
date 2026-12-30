'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import MobileHeader from './MobileHeader';

const COLLAPSED_KEY = 'kr-sidebar-collapsed';

/**
 * ContentWrapper
 *
 * - Adjusts left margin to match sidebar width (collapsed vs expanded)
 * - Renders MobileHeader at the top so it stacks correctly above page content
 *   (this fixes the mobile layout where content appeared to the right of an
 *   invisible gap because MobileHeader was a sibling of the content div)
 * - On chat routes (/chat/**), locks the wrapper to the viewport height
 *   (h-dvh + overflow-hidden) so the chat layout's internal flex/overflow
 *   handles scrolling. Without a definite height here, the min-h-0 /
 *   overflow-y-auto chain inside the chat never engages: the message area
 *   grows with its content and pushes the input bar below the fold.
 */
export default function ContentWrapper({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    const [collapsed, setCollapsed] = useState(() => {
        if (typeof window !== 'undefined') {
            return localStorage.getItem(COLLAPSED_KEY) === '1';
        }
        return false;
    });

    // Chat routes: disable parent scroll so chat layout handles its own
    const isChatRoute = pathname?.startsWith('/chat') || pathname?.startsWith('/analytics-ai');

    useEffect(() => {
        const sync = () => {
            setCollapsed(localStorage.getItem(COLLAPSED_KEY) === '1');
        };
        window.addEventListener('storage', sync);
        window.addEventListener('kr-sidebar-toggle', sync);
        return () => {
            window.removeEventListener('storage', sync);
            window.removeEventListener('kr-sidebar-toggle', sync);
        };
    }, []);

    return (
        <div
            className={`flex min-h-0 flex-1 flex-col transition-all duration-200 ${collapsed ? 'lg:ml-16' : 'lg:ml-64'} ${isChatRoute ? 'h-dvh overflow-hidden' : ''}`}
        >
            {/* Mobile sticky header — placed here so it's inside the flex column */}
            <MobileHeader />

            {isChatRoute ? (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                    {children}
                </div>
            ) : (
                <main className="min-h-dvh overflow-x-hidden">{children}</main>
            )}
        </div>
    );
}
