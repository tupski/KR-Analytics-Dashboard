import { describe, expect, it, vi } from 'vitest';
import {
    getCutoffYearMonth,
    getMonthlyWindowStart,
    refreshDailyRevenue,
    refreshExpenseSummary,
    refreshMonthlySummary,
    wibDateString,
} from '../../sync-worker/src/sync/summary';

/**
 * Regression test for the 2026-12-29 sync failure:
 *   duplicate key value violates unique constraint
 *   "analytics_monthly_summary_pkey"
 *
 * The summary queries SELECT COALESCE(apartment_location, 'Unknown') but
 * originally grouped by the raw column name. In PostgreSQL,
 * `GROUP BY apartment_location` resolves to the INPUT column (not the
 * output alias), so a NULL location and a literal 'Unknown' location form
 * two separate groups that both insert as 'Unknown' — duplicate PK.
 *
 * Every GROUP BY must therefore group by the normalized expression.
 */
function mockPool() {
    const sql: string[] = [];
    const params: unknown[][] = [];
    const query = vi.fn(async (text: string, values?: unknown[]) => {
        sql.push(text);
        params.push(values ?? []);
        return { rows: [{ id: 1, cnt: '0' }], rowCount: 0 };
    });
    return { pool: { query } as never, sql, params };
}

function groupByClauses(sql: string[]): string[] {
    return sql.flatMap((text) =>
        [...text.matchAll(/GROUP BY ([^\n]+)/g)].map((m) => m[1].trim()),
    );
}

describe('occupancy hours mart', () => {
    it('menghitung dua mode hari bisnis dengan potong batas jendela', async () => {
        const { refreshOccupancyHours } = await import('../../sync-worker/src/sync/summary');
        const { pool, sql } = mockPool();
        await refreshOccupancyHours(pool, { mode: 'window' });
        const insert = sql.find(s => s.includes('INSERT INTO analytics_occupancy_hours'))!;
        expect(insert).toContain("('hotel_day', $2::int)");
        expect(insert).toContain("('calendar_day', 0)");
        expect(insert).toContain('LEAST(s.stay_end, w.window_end)');
        expect(insert).toContain('GREATEST(s.stay_start, w.window_start)');
        expect(insert).toContain('GROUP BY business_date, mode, apartment_location, room_number');
    });
});

describe('summary refresh grouping keys', () => {
    it('monthly summary groups by normalized location in every step', async () => {
        const { pool, sql } = mockPool();
        await refreshMonthlySummary(pool, { mode: 'window' });

        const clauses = groupByClauses(sql);
        // revenue, expenses update, expenses insert, bills update,
        // bills insert, marketing fees
        expect(clauses).toHaveLength(6);
        for (const clause of clauses) {
            expect(clause).toMatch(
                /^year, month, COALESCE\((t\.)?apartment_location, 'Unknown'\)$/,
            );
        }
    });

    it('daily revenue groups by normalized location', async () => {
        const { pool, sql } = mockPool();
        await refreshDailyRevenue(pool, { mode: 'window' });

        expect(groupByClauses(sql)).toEqual([
            "date_wib, COALESCE(apartment_location, 'Unknown')",
        ]);
    });

    it('expense summary groups by normalized location and category', async () => {
        const { pool, sql } = mockPool();
        await refreshExpenseSummary(pool, { mode: 'window' });

        expect(groupByClauses(sql)).toEqual([
            "tanggal, COALESCE(apartment_location, 'Unknown'), COALESCE(category, 'Lainnya')",
        ]);
    });
});

/**
 * Regression test for the second 2026-12-29 duplicate-key failure.
 *
 * Production log: cutoff instant 2026-09-30T17:00:00Z (= 2026-10-01
 * 00:00 WIB), cutoff_ym=202610, DELETE removed 0 rows — then the insert
 * steps filtered from the cutoff cast to ::date in a UTC session
 * (2026-09-30), re-inserting September groups that still existed.
 * The monthly insert window must start on the first WIB day of the
 * cutoff month, aligned with the month-based DELETE.
 */
describe('monthly summary timezone cutoff', () => {
    it('maps the boundary instant to the WIB calendar date', () => {
        expect(wibDateString(new Date('2026-09-30T17:00:00.000Z'))).toBe('2026-10-01');
        expect(wibDateString(new Date('2026-09-30T16:59:59.000Z'))).toBe('2026-09-30');
    });

    it('starts the monthly window on 2026-10-01 for that cutoff', () => {
        // 90 days after the 2026-10-01 WIB cutoff, at WIB midnight.
        const now = new Date('2026-12-29T17:00:00.000Z');
        expect(getCutoffYearMonth({ mode: 'window' }, now)).toBe(202610);
        expect(getMonthlyWindowStart({ mode: 'window' }, now)).toBe('2026-10-01');
    });

    it('passes the month-start window to every monthly step', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-29T17:00:00.000Z'));
        try {
            const { pool, sql, params } = mockPool();
            await refreshMonthlySummary(pool, { mode: 'window' });

            const monthlyParams = params.filter((_, i) =>
                /analytics_monthly_summary|FROM transactions|FROM pengeluaran|FROM tagihan/.test(sql[i]),
            );
            // DELETE + net-profit + count use cutoff_ym; all data steps
            // must use the aligned month start, never 2026-09-30.
            expect(monthlyParams).toContainEqual([202610]);
            const dateParams = monthlyParams.flat().filter(
                (value): value is string => typeof value === 'string',
            );
            expect(dateParams.length).toBeGreaterThan(0);
            expect(new Set(dateParams)).toEqual(new Set(['2026-10-01']));
        } finally {
            vi.useRealTimers();
        }
    });
});
