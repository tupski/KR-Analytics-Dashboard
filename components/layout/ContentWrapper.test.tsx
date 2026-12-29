import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ContentWrapper from './ContentWrapper';

/**
 * Regresi layout KR·AI (30 Des 2026): halaman chat tidak bisa di-scroll
 * dengan benar dan kotak input terdorong ke bawah layar.
 *
 * Akar masalahnya: tidak ada ancestor dengan tinggi pasti (layout dashboard
 * hanya min-h-dvh, ContentWrapper rute chat hanya overflow-hidden), sehingga
 * rantai flex min-h-0 + overflow-y-auto di dalam chat tidak pernah aktif dan
 * area pesan memanjang mengikuti isi.
 *
 * Perbaikannya: rute chat dikunci ke tinggi viewport (h-dvh) di
 * ContentWrapper, rute lain tetap scroll halaman seperti biasa.
 */

const nav = vi.hoisted(() => ({ pathname: '/chat/abc123' }));

vi.mock('next/navigation', () => ({
    usePathname: () => nav.pathname,
}));

describe('ContentWrapper layout rute chat', () => {
    it('rute chat dikunci setinggi viewport agar area pesan scroll sendiri dan input tetap terlihat', () => {
        nav.pathname = '/chat/abc123';
        const { container } = render(
            <ContentWrapper>
                <div>isi chat</div>
            </ContentWrapper>,
        );

        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper).toHaveClass('h-dvh');
        expect(wrapper).toHaveClass('overflow-hidden');
        expect(wrapper).toHaveClass('flex');
        expect(wrapper).toHaveClass('flex-col');
        expect(wrapper).toHaveClass('min-h-0');

        // Pembungkus langsung halaman chat: sisa tinggi, boleh menyusut,
        // tidak ikut scroll — scroll hanya di area pesan/sidebar di dalamnya.
        const chatArea = screen.getByText('isi chat').parentElement as HTMLElement;
        expect(chatArea).toHaveClass('flex-1');
        expect(chatArea).toHaveClass('min-h-0');
        expect(chatArea).toHaveClass('overflow-hidden');

        // Rute chat tidak memakai <main> scroll halaman.
        expect(container.querySelector('main')).toBeNull();
    });

    it('rute /analytics-ai juga dikunci setinggi viewport', () => {
        nav.pathname = '/analytics-ai';
        const { container } = render(
            <ContentWrapper>
                <div>isi chat</div>
            </ContentWrapper>,
        );

        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper).toHaveClass('h-dvh');
        expect(wrapper).toHaveClass('overflow-hidden');
    });

    it('rute non-chat tidak dikunci dan tetap memakai main scroll halaman', () => {
        nav.pathname = '/dashboard';
        const { container } = render(
            <ContentWrapper>
                <div>isi dashboard</div>
            </ContentWrapper>,
        );

        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper).not.toHaveClass('h-dvh');
        expect(wrapper).not.toHaveClass('overflow-hidden');

        const main = container.querySelector('main');
        expect(main).not.toBeNull();
        expect(main).toHaveTextContent('isi dashboard');
    });
});
