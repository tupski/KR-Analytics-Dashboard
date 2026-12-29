import { Pool } from 'pg';
import { updateMetadata } from './metadata';
import { getSupabaseClient } from '../supabase';
import { startSyncLog, completeSyncLog } from './logger';

// ─── Types ───────────────────────────────────────────────────────────

const DEFAULT_WINDOW_DAYS = 90;

export interface RefreshOptions {
    mode: 'window' | 'full';
    windowDays?: number;
}

export interface SummaryResult {
    tableName: string;
    rowsInserted: number;
    durationMs: number;
}

interface SummaryTableRefresh {
    tableName: string;
    fn: (pool: Pool, opts: RefreshOptions) => Promise<SummaryResult>;
}

// ─── WIB Helpers ─────────────────────────────────────────────────────

const WIB_TIME_ZONE = 'Asia/Jakarta';

/**
 * Calendar date (YYYY-MM-DD) of an instant in WIB, independent of the
 * server/session timezone. E.g. 2026-09-30T17:00:00Z is already
 * 2026-10-01 00:00 in Jakarta, so this returns '2026-10-01' — casting
 * that instant to ::date in a UTC Postgres session would wrongly give
 * '2026-09-30'.
 */
export function wibDateString(instant: Date): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: WIB_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(instant);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
}

/** WIB calendar date `windowDays` before `now`, as a UTC-midnight Date. */
function getCutoffWibDate(opts: RefreshOptions, now: Date): Date {
    const days = opts.windowDays ?? DEFAULT_WINDOW_DAYS;
    const [year, month, day] = wibDateString(now).split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day - days));
}

/** Return YYYY-MM-DD cutoff date string (WIB) */
export function getCutoffDate(opts: RefreshOptions, now: Date = new Date()): string {
    if (opts.mode === 'full') return '1970-01-01';
    return getCutoffWibDate(opts, now).toISOString().split('T')[0];
}

/** Return YYYYMM integer cutoff for month-based tables */
export function getCutoffYearMonth(opts: RefreshOptions, now: Date = new Date()): number {
    if (opts.mode === 'full') return 0;
    const cutoff = getCutoffWibDate(opts, now);
    return cutoff.getUTCFullYear() * 100 + (cutoff.getUTCMonth() + 1);
}

/**
 * First day (YYYY-MM-DD, WIB) of the monthly-summary window.
 *
 * The monthly DELETE removes whole months (`year*100+month >= cutoff_ym`),
 * so every INSERT/UPSERT step must filter from the first day of that same
 * month. Filtering from the raw cutoff date instead re-inserts a partial
 * previous month whose rows were never deleted — duplicate key on
 * analytics_monthly_summary_pkey (seen 2026-12-29: cutoff instant
 * 2026-09-30T17:00Z = 2026-10-01 WIB, cutoff_ym=202610 deleted nothing,
 * but the insert window started 2026-09-30 and collided with the existing
 * September rows).
 */
export function getMonthlyWindowStart(opts: RefreshOptions, now: Date = new Date()): string {
    if (opts.mode === 'full') return '1970-01-01';
    const cutoffYM = getCutoffYearMonth(opts, now);
    const year = Math.floor(cutoffYM / 100);
    const month = String(cutoffYM % 100).padStart(2, '0');
    return `${year}-${month}-01`;
}

// ─── Metadata Helper ─────────────────────────────────────────────────

async function updateSummaryMetadata(
    pool: Pool,
    tableName: string,
    rowCount: number,
    status: string,
    error: string | null,
    cutoffDate: string | null
): Promise<void> {
    const updates: Record<string, unknown> = {
        last_sync_at: new Date(),
        row_count: rowCount,
        sync_status: status,
        error_message: error,
    };
    if (cutoffDate) {
        updates.summary_refresh_range_start = cutoffDate;
    }
    await updateMetadata(pool, tableName, updates as any);
}

// ═══════════════════════════════════════════════════════════════════════
// 1. analytics_daily_revenue
// ═══════════════════════════════════════════════════════════════════════
//
// Source: local transactions mirror table
// Columns: cash_amount, transfer_amount → cash_revenue, transfer_revenue
// Grouped by: (created_at WIB date, apartment_location)
// Filter: is_deleted = false
//
// ═══════════════════════════════════════════════════════════════════════

export async function refreshDailyRevenue(pool: Pool, opts: RefreshOptions): Promise<SummaryResult> {
    const startTime = Date.now();
    const logId = await startSyncLog(pool, 'analytics_daily_revenue', 'summary');

    try {
        const cutoffDate = getCutoffDate(opts);
        console.log(`[summary:daily_revenue] Mode=${opts.mode}, cutoff=${cutoffDate}`);

        // DELETE window
        const delResult = await pool.query(
            'DELETE FROM analytics_daily_revenue WHERE date_wib >= $1',
            [cutoffDate]
        );
        console.log(`[summary:daily_revenue] Deleted ${delResult.rowCount} rows`);

        // INSERT computed from transactions mirror
        // Uses COALESCE(checkin_at, created_at) for effective date
        const insResult = await pool.query(`
            INSERT INTO analytics_daily_revenue
                (date_wib, apartment_location, total_revenue, cash_revenue, transfer_revenue,
                 transaction_count, avg_revenue_per_tx, unique_rooms)
            SELECT
                COALESCE(
                    (checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE,
                    (created_at AT TIME ZONE 'Asia/Jakarta')::DATE
                ) as date_wib,
                COALESCE(apartment_location, 'Unknown') as apartment_location,
                COALESCE(SUM(COALESCE(cash_amount,0) + COALESCE(transfer_amount,0)), 0) as total_revenue,
                COALESCE(SUM(COALESCE(cash_amount,0)), 0) as cash_revenue,
                COALESCE(SUM(COALESCE(transfer_amount,0)), 0) as transfer_revenue,
                COUNT(*) as transaction_count,
                CASE WHEN COUNT(*) > 0
                    THEN ROUND(SUM(COALESCE(cash_amount,0) + COALESCE(transfer_amount,0)) / COUNT(*)::numeric, 2)
                    ELSE 0 END as avg_revenue_per_tx,
                COUNT(DISTINCT room_number) as unique_rooms
            FROM transactions
            WHERE is_deleted = false
              AND COALESCE(
                  (checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE,
                  (created_at AT TIME ZONE 'Asia/Jakarta')::DATE
              ) >= $1
            GROUP BY date_wib, COALESCE(apartment_location, 'Unknown')
            ORDER BY date_wib, apartment_location
        `, [cutoffDate]);

        const rowsInserted = insResult.rowCount ?? 0;
        const durationMs = Date.now() - startTime;

        await completeSyncLog(pool, logId, 'success', rowsInserted, 0);
        await updateSummaryMetadata(pool, 'analytics_daily_revenue', rowsInserted, 'ok', null, cutoffDate);

        console.log(`[summary:daily_revenue] Done: ${rowsInserted} rows in ${durationMs}ms`);
        return { tableName: 'analytics_daily_revenue', rowsInserted, durationMs };
    } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await completeSyncLog(pool, logId, 'error', 0, 0, errorMsg).catch(() => { });
        await updateSummaryMetadata(pool, 'analytics_daily_revenue', 0, 'error', errorMsg, null).catch(() => { });
        throw err;
    }
}

// ═══════════════════════════════════════════════════════════════════════
// 2. analytics_monthly_summary
// ═══════════════════════════════════════════════════════════════════════
//
// Sources:
//   - transactions → revenue (cash_amount + transfer_amount)
//   - pengeluaran → expenses (jumlah)
//   - tagihan_bulanan → bills (paid/unpaid counts & amounts)
//   - tagihan_fee_lunas_items → marketing fees (joined to transactions for location)
// PK: (year, month, apartment_location)
//
// NOTE: every GROUP BY below groups by the NORMALIZED key
// COALESCE(apartment_location, 'Unknown'), never the raw column. In
// PostgreSQL, GROUP BY apartment_location resolves to the input column,
// so NULL and a literal 'Unknown' would form two groups that both insert
// as 'Unknown' and violate the PK (duplicate key, seen 2026-12-29).
//
// ═══════════════════════════════════════════════════════════════════════

export async function refreshMonthlySummary(pool: Pool, opts: RefreshOptions): Promise<SummaryResult> {
    const startTime = Date.now();
    const logId = await startSyncLog(pool, 'analytics_monthly_summary', 'summary');

    try {
        const monthStart = getMonthlyWindowStart(opts);
        const cutoffYM = getCutoffYearMonth(opts);
        console.log(`[summary:monthly] Mode=${opts.mode}, cutoff_ym=${cutoffYM}, window_start=${monthStart}`);

        // DELETE window
        const delResult = await pool.query(
            'DELETE FROM analytics_monthly_summary WHERE (year * 100 + month) >= $1',
            [cutoffYM]
        );
        console.log(`[summary:monthly] Deleted ${delResult.rowCount} rows`);

        // ── Step 1: INSERT revenue data from transactions ──
        // Uses COALESCE(checkin_at, created_at) for effective date
        const revResult = await pool.query(`
            INSERT INTO analytics_monthly_summary
                (year, month, apartment_location, total_revenue, cash_revenue, transfer_revenue, transaction_count)
            SELECT
                EXTRACT(YEAR FROM COALESCE(checkin_at, created_at) AT TIME ZONE 'Asia/Jakarta')::int as year,
                EXTRACT(MONTH FROM COALESCE(checkin_at, created_at) AT TIME ZONE 'Asia/Jakarta')::int as month,
                COALESCE(apartment_location, 'Unknown') as apartment_location,
                COALESCE(SUM(COALESCE(cash_amount,0) + COALESCE(transfer_amount,0)), 0) as total_revenue,
                COALESCE(SUM(COALESCE(cash_amount,0)), 0) as cash_revenue,
                COALESCE(SUM(COALESCE(transfer_amount,0)), 0) as transfer_revenue,
                COUNT(*) as transaction_count
            FROM transactions
            WHERE is_deleted = false
              AND COALESCE(
                  (checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE,
                  (created_at AT TIME ZONE 'Asia/Jakarta')::DATE
              ) >= $1
            GROUP BY year, month, COALESCE(apartment_location, 'Unknown')
        `, [monthStart]);
        console.log(`[summary:monthly] Revenue rows: ${revResult.rowCount}`);

        // ── Step 2: UPSERT expenses from pengeluaran ──
        // First, UPDATE existing rows that already have revenue
        const expResult = await pool.query(`
            UPDATE analytics_monthly_summary m
            SET
                total_expenses = sub.total_expenses,
                expense_count = sub.expense_count
            FROM (
                SELECT
                    EXTRACT(YEAR FROM tanggal)::int as year,
                    EXTRACT(MONTH FROM tanggal)::int as month,
                    COALESCE(apartment_location, 'Unknown') as apartment_location,
                    COALESCE(SUM(jumlah), 0) as total_expenses,
                    COUNT(*) as expense_count
                FROM pengeluaran
                WHERE is_deleted = false
                  AND tanggal >= $1::date
                GROUP BY year, month, COALESCE(apartment_location, 'Unknown')
            ) sub
            WHERE m.year = sub.year AND m.month = sub.month AND m.apartment_location = sub.apartment_location
        `, [monthStart]);
        console.log(`[summary:monthly] Expenses updated: ${expResult.rowCount} rows`);

        // Then INSERT rows for months that have expenses but no revenue yet
        await pool.query(`
            INSERT INTO analytics_monthly_summary
                (year, month, apartment_location, total_expenses, expense_count)
            SELECT
                sub.year, sub.month, sub.apartment_location,
                sub.total_expenses, sub.expense_count
            FROM (
                SELECT
                    EXTRACT(YEAR FROM tanggal)::int as year,
                    EXTRACT(MONTH FROM tanggal)::int as month,
                    COALESCE(apartment_location, 'Unknown') as apartment_location,
                    COALESCE(SUM(jumlah), 0) as total_expenses,
                    COUNT(*) as expense_count
                FROM pengeluaran
                WHERE is_deleted = false
                  AND tanggal >= $1::date
                GROUP BY year, month, COALESCE(apartment_location, 'Unknown')
            ) sub
            WHERE NOT EXISTS (
                SELECT 1 FROM analytics_monthly_summary m
                WHERE m.year = sub.year AND m.month = sub.month AND m.apartment_location = sub.apartment_location
            )
        `, [monthStart]);

        // ── Step 3: UPSERT bills from tagihan_bulanan ──
        // UPDATE existing rows
        await pool.query(`
            UPDATE analytics_monthly_summary m
            SET
                paid_bills_count = sub.paid_count,
                unpaid_bills_count = sub.unpaid_count,
                paid_bills_amount = sub.paid_amount,
                unpaid_bills_amount = sub.unpaid_amount
            FROM (
                SELECT
                    EXTRACT(YEAR FROM due_date)::int as year,
                    EXTRACT(MONTH FROM due_date)::int as month,
                    COALESCE(apartment_location, 'Unknown') as apartment_location,
                    COUNT(*) FILTER (WHERE status = 'paid') as paid_count,
                    COUNT(*) FILTER (WHERE status = 'unpaid') as unpaid_count,
                    COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) as paid_amount,
                    COALESCE(SUM(amount) FILTER (WHERE status = 'unpaid'), 0) as unpaid_amount
                FROM tagihan_bulanan
                WHERE is_deleted = false
                  AND due_date >= $1::date
                GROUP BY year, month, COALESCE(apartment_location, 'Unknown')
            ) sub
            WHERE m.year = sub.year AND m.month = sub.month AND m.apartment_location = sub.apartment_location
        `, [monthStart]);

        // INSERT rows for bill-only months
        await pool.query(`
            INSERT INTO analytics_monthly_summary
                (year, month, apartment_location, paid_bills_count, unpaid_bills_count,
                 paid_bills_amount, unpaid_bills_amount)
            SELECT
                sub.year, sub.month, sub.apartment_location,
                sub.paid_count, sub.unpaid_count,
                sub.paid_amount, sub.unpaid_amount
            FROM (
                SELECT
                    EXTRACT(YEAR FROM due_date)::int as year,
                    EXTRACT(MONTH FROM due_date)::int as month,
                    COALESCE(apartment_location, 'Unknown') as apartment_location,
                    COUNT(*) FILTER (WHERE status = 'paid') as paid_count,
                    COUNT(*) FILTER (WHERE status = 'unpaid') as unpaid_count,
                    COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) as paid_amount,
                    COALESCE(SUM(amount) FILTER (WHERE status = 'unpaid'), 0) as unpaid_amount
                FROM tagihan_bulanan
                WHERE is_deleted = false
                  AND due_date >= $1::date
                GROUP BY year, month, COALESCE(apartment_location, 'Unknown')
            ) sub
            WHERE NOT EXISTS (
                SELECT 1 FROM analytics_monthly_summary m
                WHERE m.year = sub.year AND m.month = sub.month AND m.apartment_location = sub.apartment_location
            )
        `, [monthStart]);

        // ── Step 4: UPDATE marketing fees from tagihan_fee_lunas_items ──
        // Join to transactions for apartment_location
        await pool.query(`
            UPDATE analytics_monthly_summary m
            SET
                total_marketing_fees = sub.total_fees,
                paid_fees_amount = sub.total_fees
            FROM (
                SELECT
                    EXTRACT(YEAR FROM COALESCE(t.checkin_at, t.created_at) AT TIME ZONE 'Asia/Jakarta')::int as year,
                    EXTRACT(MONTH FROM COALESCE(t.checkin_at, t.created_at) AT TIME ZONE 'Asia/Jakarta')::int as month,
                    COALESCE(t.apartment_location, 'Unknown') as apartment_location,
                    COALESCE(SUM(i.fee_amount), 0) as total_fees
                FROM tagihan_fee_lunas_items i
                JOIN transactions t ON t.id = i.transaction_id
                WHERE i.is_deleted = false AND t.is_deleted = false
                  AND COALESCE(
                      (t.checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE,
                      (t.created_at AT TIME ZONE 'Asia/Jakarta')::DATE
                  ) >= $1
                GROUP BY year, month, COALESCE(t.apartment_location, 'Unknown')
            ) sub
            WHERE m.year = sub.year AND m.month = sub.month AND m.apartment_location = sub.apartment_location
        `, [monthStart]);

        // ── Step 5: Compute net_profit for all affected rows ──
        const profitResult = await pool.query(`
            UPDATE analytics_monthly_summary
            SET net_profit = COALESCE(total_revenue, 0) - COALESCE(total_expenses, 0),
                computed_at = NOW()
            WHERE (year * 100 + month) >= $1
        `, [cutoffYM]);
        console.log(`[summary:monthly] Net profit updated: ${profitResult.rowCount} rows`);

        // Count total rows in window
        const countResult = await pool.query(
            'SELECT COUNT(*) as cnt FROM analytics_monthly_summary WHERE (year * 100 + month) >= $1',
            [cutoffYM]
        );
        const rowsInserted = parseInt(countResult.rows[0]?.cnt || '0', 10);
        const durationMs = Date.now() - startTime;

        await completeSyncLog(pool, logId, 'success', rowsInserted, 0);
        await updateSummaryMetadata(pool, 'analytics_monthly_summary', rowsInserted, 'ok', null, monthStart);

        console.log(`[summary:monthly] Done: ${rowsInserted} rows in ${durationMs}ms`);
        return { tableName: 'analytics_monthly_summary', rowsInserted, durationMs };
    } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await completeSyncLog(pool, logId, 'error', 0, 0, errorMsg).catch(() => { });
        await updateSummaryMetadata(pool, 'analytics_monthly_summary', 0, 'error', errorMsg, null).catch(() => { });
        throw err;
    }
}

// ═══════════════════════════════════════════════════════════════════════
// 3. analytics_expense_summary
// ═══════════════════════════════════════════════════════════════════════
//
// Source: local pengeluaran mirror table
// Columns: tanggal → date_wib, apartment_location, category → category
// Grouped by: (tanggal, apartment_location, category)
// Filter: is_deleted = false
//
// ═══════════════════════════════════════════════════════════════════════

export async function refreshExpenseSummary(pool: Pool, opts: RefreshOptions): Promise<SummaryResult> {
    const startTime = Date.now();
    const logId = await startSyncLog(pool, 'analytics_expense_summary', 'summary');

    try {
        const cutoffDate = getCutoffDate(opts);
        console.log(`[summary:expense] Mode=${opts.mode}, cutoff=${cutoffDate}`);

        // DELETE window
        const delResult = await pool.query(
            'DELETE FROM analytics_expense_summary WHERE date_wib >= $1',
            [cutoffDate]
        );
        console.log(`[summary:expense] Deleted ${delResult.rowCount} rows`);

        // INSERT computed from pengeluaran mirror
        const insResult = await pool.query(`
            INSERT INTO analytics_expense_summary
                (date_wib, apartment_location, category, total_amount, expense_count)
            SELECT
                tanggal as date_wib,
                COALESCE(apartment_location, 'Unknown') as apartment_location,
                COALESCE(category, 'Lainnya') as category,
                COALESCE(SUM(jumlah), 0) as total_amount,
                COUNT(*) as expense_count
            FROM pengeluaran
            WHERE is_deleted = false
              AND tanggal >= $1::date
            GROUP BY tanggal, COALESCE(apartment_location, 'Unknown'), COALESCE(category, 'Lainnya')
            ORDER BY tanggal, apartment_location, category
        `, [cutoffDate]);

        const rowsInserted = insResult.rowCount ?? 0;
        const durationMs = Date.now() - startTime;

        await completeSyncLog(pool, logId, 'success', rowsInserted, 0);
        await updateSummaryMetadata(pool, 'analytics_expense_summary', rowsInserted, 'ok', null, cutoffDate);

        console.log(`[summary:expense] Done: ${rowsInserted} rows in ${durationMs}ms`);
        return { tableName: 'analytics_expense_summary', rowsInserted, durationMs };
    } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await completeSyncLog(pool, logId, 'error', 0, 0, errorMsg).catch(() => { });
        await updateSummaryMetadata(pool, 'analytics_expense_summary', 0, 'error', errorMsg, null).catch(() => { });
        throw err;
    }
}

// ═══════════════════════════════════════════════════════════════════════
// 4. analytics_occupancy_daily
// ═══════════════════════════════════════════════════════════════════════
//
// OCCUPANCY DEFINITION:
//   A room is considered "occupied" on a given date (WIB) if there is
//   at least 1 transaction with a stay spanning that date, based on
//   checkin_at → checkout_at (exclusive) in WIB timezone.
//
//   Uses generate_series() to produce 1 row per night of stay:
//     checkin June 1, checkout June 4 → rows for June 1, 2, 3
//
// Edge cases:
//   - Same-day stay (checkin = checkout at same date WIB) → 1 row
//   - Active stay (checkout IS NULL) → from checkin to yesterday
//   - Multiple transactions same room same date → latest wins (DISTINCT ON)
//   - Window filter: transactions whose stay overlaps [cutoff, ∞)
//
// Source: local transactions mirror table
// PK: (date_wib, apartment_location, room_number)
// Filter: is_deleted = false, room_number IS NOT NULL, checkin_at IS NOT NULL
//
// ═══════════════════════════════════════════════════════════════════════

/**
 * Refresh `analytics_occupancy_daily` — Daily Occupancy Boolean / Room-Day Utilization.
 *
 * ## Definition
 * - Grain: 1 row per `(date_wib, apartment_location, room_number)`.
 * - Each row = that room was occupied at least once on that calendar date (WIB).
 * - Same-day transit (even 3 hours) = 1 occupied room-day.
 * - Multiple same-day usages = still 1 occupied room-day (deduplicated via DISTINCT ON).
 * - Do NOT use row count as usage frequency — that is a separate metric.
 *
 * ## Stay-Span Model
 * - Uses `generate_series()` from checkin date to (checkout date - 1) in WIB.
 * - Multi-night stays produce 1 row per calendar date the stay spans.
 * - Checkout date is exclusive (the guest vacated before that date starts).
 *
 * ## Metadata Columns
 * - `transaction_id`, `customer_name`, `checkin_at`, `checkout_at` =
 *   sample/debug metadata only — populated from the latest transaction
 *   (deterministic via `DISTINCT ON ... ORDER BY transaction_id DESC`).
 * - Not authoritative for frequency counting.
 *
 * ## Active Stay (`checkout_at IS NULL`) Policy
 * - Counts up to `(NOW() AT TIME ZONE 'Asia/Jakarta')::DATE - 1` (yesterday WIB).
 * - Daily analytics only for completed calendar days.
 * - Today's active occupancy NOT included — use `getLiveOccupancy()` instead.
 *
 * ## PK Safety
 * - `DISTINCT ON (date_wib, apartment_location, room_number)` prevents duplicates.
 * - `ON CONFLICT ... DO UPDATE SET` is a safety net for any edge case.
 *
 * ## Usage Frequency
 * - Frequency / unit turnover is a separate metric for future PR
 *   (e.g. `analytics_unit_usage_daily` table). Not implemented here.
 */
export async function refreshOccupancyDaily(pool: Pool, opts: RefreshOptions): Promise<SummaryResult> {
    const startTime = Date.now();
    const logId = await startSyncLog(pool, 'analytics_occupancy_daily', 'summary');

    try {
        const cutoffDate = getCutoffDate(opts);
        console.log(`[summary:occupancy] Mode=${opts.mode}, cutoff=${cutoffDate}`);

        // DELETE window
        const delResult = await pool.query(
            'DELETE FROM analytics_occupancy_daily WHERE date_wib >= $1',
            [cutoffDate]
        );
        console.log(`[summary:occupancy] Deleted ${delResult.rowCount} rows`);

        // INSERT: One row per night of stay using generate_series from checkin to checkout-1.
        // DISTINCT ON deduplicates when multiple transactions overlap same room+date.
        // ON CONFLICT handles PK collision safety net (shouldn't trigger due to DISTINCT ON).
        const insResult = await pool.query(`
            WITH stay_dates AS (
                SELECT DISTINCT ON (gs.date_wib, gs.apartment_location, gs.room_number)
                    gs.date_wib,
                    gs.apartment_location,
                    gs.room_number,
                    gs.transaction_id,
                    gs.customer_name,
                    gs.checkin_at,
                    gs.checkout_at
                FROM (
                    SELECT
                        t.id AS transaction_id,
                        COALESCE(t.apartment_location, 'Unknown') AS apartment_location,
                        COALESCE(t.room_number, 'Unknown') AS room_number,
                        t.customer_name,
                        t.checkin_at,
                        t.checkout_at,
                        generate_series(
                            GREATEST((t.checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE, $1::date),
                            CASE
                                WHEN t.checkout_at IS NULL
                                    THEN (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE - 1
                                WHEN (t.checkout_at AT TIME ZONE 'Asia/Jakarta')::DATE
                                     <= (t.checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE
                                    THEN (t.checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE
                                ELSE (t.checkout_at AT TIME ZONE 'Asia/Jakarta')::DATE - 1
                            END,
                            '1 day'::interval
                        )::DATE AS date_wib
                    FROM transactions t
                    WHERE t.is_deleted = false
                      AND t.room_number IS NOT NULL
                      AND t.checkin_at IS NOT NULL
                      AND (
                          t.checkout_at IS NULL
                          OR (t.checkout_at AT TIME ZONE 'Asia/Jakarta')::DATE >= $1::date
                          OR (t.checkin_at AT TIME ZONE 'Asia/Jakarta')::DATE >= $1::date
                      )
                ) gs
                ORDER BY gs.date_wib, gs.apartment_location, gs.room_number, gs.transaction_id DESC
            )
            INSERT INTO analytics_occupancy_daily
                (date_wib, apartment_location, room_number, is_occupied,
                 transaction_id, customer_name, checkin_at, checkout_at)
            SELECT
                sd.date_wib,
                sd.apartment_location,
                sd.room_number,
                TRUE,
                sd.transaction_id,
                sd.customer_name,
                sd.checkin_at,
                sd.checkout_at
            FROM stay_dates sd
            ORDER BY sd.date_wib, sd.apartment_location, sd.room_number
            ON CONFLICT (date_wib, apartment_location, room_number)
            DO UPDATE SET
                is_occupied = TRUE,
                transaction_id = EXCLUDED.transaction_id,
                customer_name = EXCLUDED.customer_name,
                checkin_at = EXCLUDED.checkin_at,
                checkout_at = EXCLUDED.checkout_at,
                computed_at = NOW()
        `, [cutoffDate]);

        const rowsInserted = insResult.rowCount ?? 0;
        const durationMs = Date.now() - startTime;

        await completeSyncLog(pool, logId, 'success', rowsInserted, 0);
        await updateSummaryMetadata(pool, 'analytics_occupancy_daily', rowsInserted, 'ok', null, cutoffDate);

        console.log(`[summary:occupancy] Done: ${rowsInserted} rows in ${durationMs}ms`);
        return { tableName: 'analytics_occupancy_daily', rowsInserted, durationMs };
    } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await completeSyncLog(pool, logId, 'error', 0, 0, errorMsg).catch(() => { });
        await updateSummaryMetadata(pool, 'analytics_occupancy_daily', 0, 'error', errorMsg, null).catch(() => { });
        throw err;
    }
}


// ═══════════════════════════════════════════════════════════════════════
// 4b. analytics_occupancy_hours — okupansi jam-unit, dua mode hari bisnis
// ═══════════════════════════════════════════════════════════════════════
//
// Grain: (business_date, mode, apartment_location, room_number).
// mode hotel_day (default): jendela 12.00–12.00 WIB.
// mode calendar_day: jendela 00.00–00.00 WIB. Keduanya dihitung sekaligus
// supaya pilihan mode di UI tidak butuh refresh ulang.
// Label business_date = tanggal MULAI jendela (check-in 02.00 -> kemarin
// pada mode hotel_day). Rentang inap dipotong di batas jendela:
// sold_hours proporsional, revenue dialokasikan proporsional jam segmen,
// turn_count = stay yang check-in di jendela itu.
// checkout NULL -> akhir efektif = checkin + rental_duration jam (default 24),
// konsisten dengan getLiveOccupancy di dashboard.

/** Jam closing dari Pengaturan (app_settings.closing_hour); default 12 bila belum diatur. */
async function fetchClosingHour(): Promise<number> {
    try {
        const { data } = await getSupabaseClient()
            .from('app_settings')
            .select('value')
            .eq('key', 'closing_hour')
            .maybeSingle();
        const h = Number((data as { value?: string } | null)?.value);
        return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 12;
    } catch {
        return 12;
    }
}

export async function refreshOccupancyHours(pool: Pool, opts: RefreshOptions): Promise<SummaryResult> {
    const startTime = Date.now();
    const logId = await startSyncLog(pool, 'analytics_occupancy_hours', 'summary');
    try {
        const cutoffDate = getCutoffDate(opts);
        const closingHour = await fetchClosingHour();
        console.log(`[summary:occupancy_hours] Mode=${opts.mode}, cutoff=${cutoffDate}, closingHour=${closingHour}`);
        const delResult = await pool.query(
            'DELETE FROM analytics_occupancy_hours WHERE business_date >= $1::date - 1',
            [cutoffDate]
        );
        console.log(`[summary:occupancy_hours] Deleted ${delResult.rowCount} rows`);

        const insResult = await pool.query(`
            WITH modes(mode, boundary_hours) AS (
                VALUES ('hotel_day', $2::int), ('calendar_day', 0)
            ),
            stays AS (
                SELECT
                    COALESCE(t.apartment_location, 'Unknown') AS apartment_location,
                    COALESCE(t.room_number, 'Unknown') AS room_number,
                    COALESCE(t.checkin_at, t.created_at) AS stay_start,
                    COALESCE(
                        t.checkout_at,
                        COALESCE(t.checkin_at, t.created_at)
                            + (COALESCE(NULLIF(t.rental_duration, 0), 24) || ' hours')::interval
                    ) AS stay_end,
                    COALESCE(t.cash_amount, 0) + COALESCE(t.transfer_amount, 0) AS revenue
                FROM transactions t
                WHERE t.is_deleted = false
                  AND t.room_number IS NOT NULL
                  AND COALESCE(t.checkin_at, t.created_at) IS NOT NULL
            ),
            segments AS (
                SELECT
                    m.mode,
                    gs.business_date::date AS business_date,
                    s.apartment_location,
                    s.room_number,
                    EXTRACT(EPOCH FROM (
                        LEAST(s.stay_end, w.window_end) - GREATEST(s.stay_start, w.window_start)
                    )) / 3600.0 AS sold_hours,
                    CASE WHEN s.stay_start >= w.window_start AND s.stay_start < w.window_end
                         THEN 1 ELSE 0 END AS is_turn,
                    s.revenue
                        * (EXTRACT(EPOCH FROM (
                            LEAST(s.stay_end, w.window_end) - GREATEST(s.stay_start, w.window_start)
                          )) / NULLIF(EXTRACT(EPOCH FROM (s.stay_end - s.stay_start)), 0))
                        AS revenue_share
                FROM stays s
                CROSS JOIN modes m
                CROSS JOIN LATERAL generate_series(
                    ((s.stay_start AT TIME ZONE 'Asia/Jakarta')
                        - (m.boundary_hours || ' hours')::interval)::date,
                    ((s.stay_end AT TIME ZONE 'Asia/Jakarta')
                        - (m.boundary_hours || ' hours')::interval
                        - interval '1 microsecond')::date,
                    '1 day'::interval
                ) AS gs(business_date)
                CROSS JOIN LATERAL (
                    SELECT
                        ((gs.business_date::date + (m.boundary_hours || ' hours')::interval)
                            AT TIME ZONE 'Asia/Jakarta') AS window_start,
                        ((gs.business_date::date + interval '1 day'
                            + (m.boundary_hours || ' hours')::interval)
                            AT TIME ZONE 'Asia/Jakarta') AS window_end
                ) w
                WHERE s.stay_end > s.stay_start
                  AND gs.business_date::date >= $1::date - 1
                  AND LEAST(s.stay_end, w.window_end) > GREATEST(s.stay_start, w.window_start)
            )
            INSERT INTO analytics_occupancy_hours
                (business_date, mode, closing_hour, apartment_location, room_number,
                 sold_hours, turn_count, revenue)
            SELECT
                business_date, mode,
                CASE WHEN mode = 'hotel_day' THEN $2::int ELSE 0 END,
                apartment_location, room_number,
                ROUND(SUM(sold_hours)::numeric, 4),
                SUM(is_turn)::int,
                ROUND(SUM(COALESCE(revenue_share, 0))::numeric, 2)
            FROM segments
            GROUP BY business_date, mode, apartment_location, room_number
            ON CONFLICT (business_date, mode, closing_hour, apartment_location, room_number)
            DO UPDATE SET
                sold_hours = EXCLUDED.sold_hours,
                turn_count = EXCLUDED.turn_count,
                revenue = EXCLUDED.revenue,
                computed_at = NOW()
        `, [cutoffDate, closingHour]);

        const rowsInserted = insResult.rowCount ?? 0;
        const durationMs = Date.now() - startTime;
        await completeSyncLog(pool, logId, 'success', rowsInserted, 0);
        await updateSummaryMetadata(pool, 'analytics_occupancy_hours', rowsInserted, 'ok', null, cutoffDate);
        console.log(`[summary:occupancy_hours] Done: ${rowsInserted} rows in ${durationMs}ms`);
        return { tableName: 'analytics_occupancy_hours', rowsInserted, durationMs };
    } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await completeSyncLog(pool, logId, 'error', 0, 0, errorMsg).catch(() => { });
        await updateSummaryMetadata(pool, 'analytics_occupancy_hours', 0, 'error', errorMsg, null).catch(() => { });
        throw err;
    }
}

// ═══════════════════════════════════════════════════════════════════════
// 5. refreshAllSummaries — run all 4 in sequence
// ═══════════════════════════════════════════════════════════════════════

export interface SyncResult {
    status: 'success' | 'error' | 'partial';
    summaries: SummaryResult[];
    errorMessage?: string;
}

export async function refreshAllSummaries(pool: Pool, opts: RefreshOptions): Promise<SyncResult> {
    console.log('\n' + '='.repeat(70));
    console.log('[summary] Starting summary refresh');
    console.log(`[summary] Mode: ${opts.mode}, window: ${opts.windowDays ?? DEFAULT_WINDOW_DAYS} days`);
    console.log('='.repeat(70));

    const tables: SummaryTableRefresh[] = [
        { tableName: 'analytics_daily_revenue', fn: refreshDailyRevenue },
        { tableName: 'analytics_monthly_summary', fn: refreshMonthlySummary },
        { tableName: 'analytics_expense_summary', fn: refreshExpenseSummary },
        { tableName: 'analytics_occupancy_daily', fn: refreshOccupancyDaily },
        { tableName: 'analytics_occupancy_hours', fn: refreshOccupancyHours },
    ];

    const results: SummaryResult[] = [];
    let hasError = false;

    for (const t of tables) {
        try {
            const result = await t.fn(pool, opts);
            results.push(result);
        } catch (err) {
            hasError = true;
            const errorMsg = err instanceof Error ? err.message : String(err);
            console.error(`[summary] ${t.tableName} FAILED: ${errorMsg}`);
            results.push({ tableName: t.tableName, rowsInserted: 0, durationMs: 0 });
        }
    }

    console.log('='.repeat(70));
    console.log('[summary] Summary refresh complete:');
    for (const r of results) {
        const status = r.durationMs === 0 ? 'FAILED' : 'ok';
        console.log(`  ${r.tableName.padEnd(35)} ${String(r.rowsInserted).padStart(8)} rows  ${status}`);
    }
    console.log('='.repeat(70));

    return {
        status: hasError ? 'partial' : 'success',
        summaries: results,
    };
}
