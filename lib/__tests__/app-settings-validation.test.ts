import { describe, expect, it } from 'vitest';
import { AppSettingsSchema, validateInput } from '@/lib/validation';

/**
 * Payload persis yang dikirim form Pengaturan (AppSettingsClient.handleSave
 * mengirim seluruh objek settings hasil fetchAppSettings).
 */
const formPayload = {
    app_name: 'Kakarama Room Analytics',
    logo_url: null,
    favicon_url: null,
    primary_color: '#2563eb',
    report_period_mode: 'calendar_day',
    closing_hour: '12',
    occupancy_target_pct: '',
    timezone: 'Asia/Jakarta',
    sidebar_behavior: 'default',
    compact_display: 'false',
    ai_insight_enabled: 'false',
    ai_insight_mode: 'ai-with-fallback',
    ai_insight_provider: '',
    ai_insight_model: '',
    ai_insight_cache_ttl_minutes: '30',
    ai_insight_auto_refresh: 'true',
};

describe('simpan Pengaturan: ganti mode hari', () => {
    it('00.00–00.00 ke 12.00–12.00 (calendar_day ke hotel_day) valid', () => {
        const result = validateInput(AppSettingsSchema, {
            ...formPayload,
            report_period_mode: 'hotel_day',
        });
        expect(result.success).toBe(true);
        expect(result.data?.report_period_mode).toBe('hotel_day');
        expect(result.data?.closing_hour).toBe('12');
        expect(result.data?.occupancy_target_pct).toBe('');
    });

    it('12.00–12.00 ke 00.00–00.00 (hotel_day ke calendar_day) valid', () => {
        const result = validateInput(AppSettingsSchema, {
            ...formPayload,
            report_period_mode: 'calendar_day',
        });
        expect(result.success).toBe(true);
        expect(result.data?.report_period_mode).toBe('calendar_day');
    });

    it('logo/favicon path lokal lama tidak menggagalkan simpan', () => {
        const result = validateInput(AppSettingsSchema, {
            ...formPayload,
            report_period_mode: 'hotel_day',
            logo_url: '/logo.png',
            favicon_url: '/favicon.ico',
        });
        expect(result.success).toBe(true);
    });

    it('jam closing 0–23 valid sebagai string maupun angka', () => {
        for (const closing_hour of ['0', '12', '23', 0, 12, 23]) {
            const result = validateInput(AppSettingsSchema, { ...formPayload, closing_hour });
            expect(result.success).toBe(true);
            expect(result.data?.closing_hour).toBe(String(closing_hour));
        }
    });

    it('target okupansi kosong = tanpa target tetap valid', () => {
        for (const occupancy_target_pct of ['', null, '80', 80, '100']) {
            const result = validateInput(AppSettingsSchema, { ...formPayload, occupancy_target_pct });
            expect(result.success).toBe(true);
        }
    });

    it('error menyebut field dalam Bahasa Indonesia, bukan "Invalid input"', () => {
        const closing = validateInput(AppSettingsSchema, { ...formPayload, closing_hour: '24' });
        expect(closing.success).toBe(false);
        expect(closing.error).toContain('Jam Closing');
        expect(closing.error).not.toContain('Invalid input');

        const mode = validateInput(AppSettingsSchema, { ...formPayload, report_period_mode: 'weekly' });
        expect(mode.success).toBe(false);
        expect(mode.error).toContain('Mode Periode Laporan');
        expect(mode.error).not.toContain('Invalid input');

        const logo = validateInput(AppSettingsSchema, { ...formPayload, logo_url: 'bukan url' });
        expect(logo.success).toBe(false);
        expect(logo.error).toContain('Logo');
        expect(logo.error).not.toContain('Invalid input');
    });
});
