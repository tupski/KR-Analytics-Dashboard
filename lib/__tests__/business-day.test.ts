import { describe, expect, it } from 'vitest';
import {
    businessDateOf,
    businessWindow,
    splitStayByBusinessDay,
    unitDayOccupancyPct,
    DEFAULT_BUSINESS_DAY_MODE,
} from '@/lib/shared/business-day';

const wib = (s: string) => new Date(`${s}+07:00`);

describe('hari bisnis dua mode', () => {
    it('default adalah hotel_day 12.00–12.00', () => {
        expect(DEFAULT_BUSINESS_DAY_MODE).toBe('hotel_day');
    });

    it('label = tanggal mulai jendela: check-in 02.00 masuk tanggal bisnis kemarin (hotel)', () => {
        expect(businessDateOf(wib('2026-12-30T02:00:00'), 'hotel_day')).toBe('2026-12-29');
        expect(businessDateOf(wib('2026-12-30T02:00:00'), 'calendar_day')).toBe('2026-12-30');
        expect(businessDateOf(wib('2026-12-30T11:59:59'), 'hotel_day')).toBe('2026-12-29');
        expect(businessDateOf(wib('2026-12-30T12:00:00'), 'hotel_day')).toBe('2026-12-30');
    });

    it('jendela hotel 29 Des = 29 Des 12.00 s/d 30 Des 12.00 WIB', () => {
        const w = businessWindow('2026-12-29', 'hotel_day');
        expect(w.start.toISOString()).toBe(wib('2026-12-29T12:00:00').toISOString());
        expect(w.endExclusive.toISOString()).toBe(wib('2026-12-30T12:00:00').toISOString());
    });
});

describe('okupansi jam-unit: potong rentang inap di batas jendela', () => {
    it('unit dijual 3+6+3 jam dalam satu hari bisnis = 12 jam = 50%', () => {
        const stays: Array<[string, string]> = [
            ['2026-12-29T13:00:00', '2026-12-29T16:00:00'],
            ['2026-12-29T17:00:00', '2026-12-29T23:00:00'],
            ['2026-12-30T02:00:00', '2026-12-30T05:00:00'],
        ];
        const perDate = new Map<string, number>();
        for (const [ci, co] of stays) {
            for (const seg of splitStayByBusinessDay(wib(ci), wib(co), 'hotel_day')) {
                perDate.set(seg.businessDate, (perDate.get(seg.businessDate) ?? 0) + seg.hours);
            }
        }
        expect(perDate.get('2026-12-29')).toBe(12);
        expect(unitDayOccupancyPct(perDate.get('2026-12-29')!)).toBe(50);
    });

    it('fullday 13.00–12.00 = 23/24 jam di hari bisnis tanggal mulai', () => {
        const segs = splitStayByBusinessDay(
            wib('2026-12-29T13:00:00'), wib('2026-12-30T12:00:00'), 'hotel_day');
        expect(segs).toEqual([{ businessDate: '2026-12-29', hours: 23 }]);
        expect(unitDayOccupancyPct(23)).toBe(95.83);
    });

    it('transit lintas jam 12.00 terbagi dua hari bisnis (hotel), utuh di kalender', () => {
        const hotel = splitStayByBusinessDay(
            wib('2026-12-29T10:00:00'), wib('2026-12-29T16:00:00'), 'hotel_day');
        expect(hotel).toEqual([
            { businessDate: '2026-12-28', hours: 2 },
            { businessDate: '2026-12-29', hours: 4 },
        ]);
        const cal = splitStayByBusinessDay(
            wib('2026-12-29T10:00:00'), wib('2026-12-29T16:00:00'), 'calendar_day');
        expect(cal).toEqual([{ businessDate: '2026-12-29', hours: 6 }]);
    });

    it('transit lintas tengah malam terbagi di kalender, utuh di hotel', () => {
        const cal = splitStayByBusinessDay(
            wib('2026-12-29T22:00:00'), wib('2026-12-30T04:00:00'), 'calendar_day');
        expect(cal).toEqual([
            { businessDate: '2026-12-29', hours: 2 },
            { businessDate: '2026-12-30', hours: 4 },
        ]);
        const hotel = splitStayByBusinessDay(
            wib('2026-12-29T22:00:00'), wib('2026-12-30T04:00:00'), 'hotel_day');
        expect(hotel).toEqual([{ businessDate: '2026-12-29', hours: 6 }]);
    });

    it('stay multi-hari: total jam segmen = durasi, hari penuh di tengah = 24', () => {
        const segs = splitStayByBusinessDay(
            wib('2026-12-29T13:00:00'), wib('2027-01-01T12:00:00'), 'hotel_day');
        expect(segs.map(s => s.hours)).toEqual([23, 24, 24]);
        expect(segs.reduce((a, s) => a + s.hours, 0)).toBe(71);
    });

    it('checkout <= checkin tidak menghasilkan segmen', () => {
        expect(splitStayByBusinessDay(wib('2026-12-29T13:00:00'), wib('2026-12-29T13:00:00'), 'hotel_day')).toEqual([]);
    });
});

describe('jam closing configurable (Pengaturan)', () => {
    it('closing 13.00: check-in 12.30 masuk tanggal bisnis kemarin, potong di 13.00', () => {
        expect(businessDateOf(wib('2026-12-30T12:30:00'), 'hotel_day', 13)).toBe('2026-12-29');
        const segs = splitStayByBusinessDay(
            wib('2026-12-29T11:00:00'), wib('2026-12-29T16:00:00'), 'hotel_day', 13);
        expect(segs).toEqual([
            { businessDate: '2026-12-28', hours: 2 },
            { businessDate: '2026-12-29', hours: 3 },
        ]);
    });
});
