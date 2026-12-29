import { describe, expect, it, vi } from 'vitest';
import {
    refreshDailyRevenue,
    refreshExpenseSummary,
    refreshMonthlySummary,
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
    const query = vi.fn(async (text: string) => {
        sql.push(text);
        return { rows: [{ id: 1, cnt: '0' }], rowCount: 0 };
    });
    return { pool: { query } as never, sql };
}

function groupByClauses(sql: string[]): string[] {
    return sql.flatMap((text) =>
        [...text.matchAll(/GROUP BY ([^\n]+)/g)].map((m) => m[1].trim()),
    );
}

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
