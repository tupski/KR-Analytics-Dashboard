import { format, parse, addDays } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';

// ============================================================
// lib/reporting-period.ts
// Central helper for report period range calculation.
//
// Supports two modes:
//   hotel_day    — 12:00 WIB – 12:00 WIB berikutnya (DEFAULT, closing hotel)
//   calendar_day — 00:00–00:00 WIB (pilihan kedua)
// Label tanggal bisnis = tanggal mulai jendela.
// ============================================================

const TIMEZONE = 'Asia/Jakarta';

export type ReportPeriodMode = 'calendar_day' | 'hotel_day';

export const REPORT_PERIOD_LABELS: Record<ReportPeriodMode, string> = {
    hotel_day: 'Hari Bisnis 12.00–12.00',
    calendar_day: 'Hari Kalender 00.00–00.00',
};

export const REPORT_PERIOD_DESCRIPTIONS: Record<ReportPeriodMode, string> = {
    hotel_day: '12.00 sampai 12.00 hari berikutnya (default)',
    calendar_day: '00.00 sampai 00.00 hari berikutnya',
};

export const DEFAULT_REPORT_PERIOD: ReportPeriodMode = 'hotel_day';

/**
 * Returns start/end date range for a given date and report period mode.
 *
 * calendar_day (default):
 *   date 2026-05-30 → start: 2026-05-30T00:00:00.000+07:00
 *                     end:   2026-05-30T23:59:59.999+07:00
 *
 * hotel_day:
 *   date 2026-05-30 → start: 2026-05-30T12:00:00.000+07:00
 *                     end:   2026-05-31T11:59:59.999+07:00
 */
export function getReportPeriodRange(
    date: Date | string,
    mode: ReportPeriodMode = DEFAULT_REPORT_PERIOD,
): { start: string; end: string } {
    const dateObj = typeof date === 'string' ? parse(date, 'yyyy-MM-dd', new Date()) : date;
    const zoned = toZonedTime(dateObj, TIMEZONE);
    const dateStr = format(zoned, 'yyyy-MM-dd');

    if (mode === 'hotel_day') {
        const nextDate = addDays(zoned, 1);
        const nextDateStr = format(nextDate, 'yyyy-MM-dd');
        return {
            start: `${dateStr}T12:00:00.000+07:00`,
            end: `${nextDateStr}T11:59:59.999+07:00`,
        };
    }

    // calendar_day (default)
    return {
        start: `${dateStr}T00:00:00.000+07:00`,
        end: `${dateStr}T23:59:59.999+07:00`,
    };
}
