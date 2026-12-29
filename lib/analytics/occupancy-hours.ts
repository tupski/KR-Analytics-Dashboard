import { queryAnalytics, parseNumeric } from './db';
import type { BusinessDayMode } from '@/lib/shared/business-day';
import { DEFAULT_BUSINESS_DAY_MODE } from '@/lib/shared/business-day';

// ============================================================
// Okupansi jam-unit dari mart analytics_occupancy_hours.
// Definisi: jam terjual (rentang inap dipotong di batas hari bisnis)
// dibagi jam tersedia (unit aktif x 24 per hari bisnis).
// Transit 3 jam = 3/24, unit dijual 3x sehari terhitung semua jamnya,
// fullday 13.00–12.00 = 23/24 pada hari bisnis tanggal mulai.
// Denominator memakai jumlah unit aktif SAAT INI dari mirror nomor_kamar
// (sejarah bergabung/berhenti unit tidak tersimpan di mirror).
// ============================================================

export interface OccupancyHoursPoint {
    date: string;
    occupancyRate: number;
    soldHours: number;
    availableHours: number;
    turnCount: number;
    /** Turn per unit per hari bisnis. */
    turnRate: number;
    revenue: number;
    /** Omset per jam tersedia (Rp/jam). */
    revenuePerAvailableHour: number;
    totalUnits: number;
    /** Unit yang terjual minimal sekali hari itu (konteks, bukan okupansi). */
    occupiedUnits: number;
}

async function totalUnits(location?: string): Promise<number> {
    const rows = location
        ? await queryAnalytics<{ n: string }>(
            `SELECT COUNT(*)::text AS n FROM nomor_kamar
             WHERE COALESCE(is_deleted, false) = false AND lokasi = $1`, [location])
        : await queryAnalytics<{ n: string }>(
            `SELECT COUNT(*)::text AS n FROM nomor_kamar
             WHERE COALESCE(is_deleted, false) = false`);
    return parseNumeric(rows[0]?.n);
}

function toPoint(
    date: string,
    sold: number,
    turns: number,
    revenue: number,
    occupiedUnits: number,
    units: number,
): OccupancyHoursPoint {
    const availableHours = units * 24;
    const cappedSold = Math.min(sold, availableHours);
    return {
        date,
        occupancyRate: availableHours > 0
            ? Math.round((cappedSold / availableHours) * 10000) / 100
            : 0,
        soldHours: Math.round(sold * 100) / 100,
        availableHours,
        turnCount: turns,
        turnRate: units > 0 ? Math.round((turns / units) * 100) / 100 : 0,
        revenue,
        revenuePerAvailableHour: availableHours > 0
            ? Math.round(revenue / availableHours)
            : 0,
        totalUnits: units,
        occupiedUnits,
    };
}

/** Tren harian jam-unit untuk rentang tanggal bisnis [startDate, endExclusive). */
export async function getOccupancyHoursTrend(
    startDate: string,
    endExclusive: string,
    mode: BusinessDayMode = DEFAULT_BUSINESS_DAY_MODE,
    location?: string,
    closingHour: number = 12,
): Promise<OccupancyHoursPoint[]> {
    const units = await totalUnits(location);
    const rows = await queryAnalytics<any>(
        `SELECT business_date::text AS date,
                COALESCE(SUM(sold_hours), 0)::text AS sold,
                COALESCE(SUM(turn_count), 0)::text AS turns,
                COALESCE(SUM(revenue), 0)::text AS revenue,
                COUNT(DISTINCT apartment_location || '|' || room_number)::text AS occupied
         FROM analytics_occupancy_hours
         WHERE mode = $3 AND closing_hour = $5 AND business_date >= $1 AND business_date < $2
           AND ($4::text IS NULL OR apartment_location = $4)
         GROUP BY business_date
         ORDER BY business_date`,
        [startDate, endExclusive, mode, location ?? null, mode === 'hotel_day' ? closingHour : 0],
    );
    const byDate = new Map(rows.map(r => [String(r.date).slice(0, 10), r]));
    const points: OccupancyHoursPoint[] = [];
    const cursor = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endExclusive}T00:00:00Z`);
    while (cursor < end) {
        const date = cursor.toISOString().slice(0, 10);
        const r = byDate.get(date);
        points.push(toPoint(
            date,
            parseNumeric(r?.sold), parseNumeric(r?.turns), parseNumeric(r?.revenue),
            parseNumeric(r?.occupied), units,
        ));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return points;
}

/** Agregat jam-unit satu periode (untuk kartu KPI). */
export async function getOccupancyHoursSummary(
    startDate: string,
    endExclusive: string,
    mode: BusinessDayMode = DEFAULT_BUSINESS_DAY_MODE,
    location?: string,
    closingHour: number = 12,
): Promise<OccupancyHoursPoint & { days: number }> {
    const trend = await getOccupancyHoursTrend(startDate, endExclusive, mode, location, closingHour);
    const days = Math.max(1, trend.length);
    const sold = trend.reduce((a, p) => a + p.soldHours, 0);
    const turns = trend.reduce((a, p) => a + p.turnCount, 0);
    const revenue = trend.reduce((a, p) => a + p.revenue, 0);
    const units = trend[0]?.totalUnits ?? 0;
    const available = units * 24 * days;
    return {
        ...toPoint(startDate, sold, turns, revenue, 0, units),
        availableHours: available,
        occupancyRate: available > 0
            ? Math.round((Math.min(sold, available) / available) * 10000) / 100
            : 0,
        turnRate: units > 0 ? Math.round((turns / (units * days)) * 100) / 100 : 0,
        revenuePerAvailableHour: available > 0 ? Math.round(revenue / available) : 0,
        days,
    };
}
