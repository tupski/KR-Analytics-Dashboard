/**
 * Penyimpanan model hasil "Ambil Model" ke tabel ai_provider_models.
 *
 * Kenapa helper ini ada (bug 30 Des 2026): provider OpenAI Compatible
 * mengembalikan 311 model, dan satu kegagalan saja menggagalkan semuanya:
 *  - model_id duplikat dalam satu batch upsert melanggar unique constraint
 *    (provider_slug, model_id) sehingga seluruh batch ditolak Postgres;
 *  - satu batch raksasa tanpa chunk;
 *  - cleanup model basi memakai filter in(...) rakitan manual tanpa quoting,
 *    padahal model_id bisa mengandung slash/koma/kurung (mis. "kr/claude-...").
 *
 * Helper ini: validasi + dedupe model_id, upsert per chunk, cleanup model
 * basi yang dihitung dari data existing lalu dihapus per chunk memakai
 * .in() (quoting diurus supabase-js), dan pesan error Bahasa Indonesia yang
 * menyebut sebabnya, bukan generik.
 */

import type { ProviderModel } from '@/types/ai-models';

/** Maksimal baris per request upsert/delete ke PostgREST. */
export const MODEL_STORAGE_CHUNK_SIZE = 100;

/** Migrasi Supabase yang harus sudah dijalankan agar kolom flag tersedia. */
export const AI_PROVIDER_MODELS_MIGRATION_FILE =
    'supabase-schema/20261230_ai_provider_models_custom_flag.sql';

export interface ModelDbRecord {
    provider_slug: string;
    provider_name: string;
    model_id: string;
    display_name: string;
    enabled: boolean;
    capabilities: ProviderModel['capabilities'];
    pricing: ProviderModel['pricing'];
    raw: ProviderModel['raw'];
    last_fetched_at: string;
    is_custom: false;
}

export interface PreparedModelRecords {
    records: ModelDbRecord[];
    /** Model yang lolos validasi + dedupe, urutan kemunculan pertama. */
    models: ProviderModel[];
    duplicateCount: number;
    skippedInvalidCount: number;
}

/**
 * model_id yang layak disimpan: string non-kosong setelah trim, tidak
 * mengandung karakter kontrol, dan tidak absurd panjangnya. Slash, titik,
 * titik dua, dash, underscore semuanya sah (ID gaya OpenRouter/9router).
 */
export function isValidModelId(modelId: unknown): modelId is string {
    if (typeof modelId !== 'string') return false;
    const trimmed = modelId.trim();
    if (trimmed.length === 0 || trimmed.length > 512) return false;
    // Karakter kontrol (termasuk newline/tab) tidak pernah sah di model_id.
    return !/[\u0000-\u001f\u007f]/.test(trimmed);
}

/**
 * Ubah model ternormalisasi menjadi record DB: buang ID tidak valid,
 * dedupe per (provider_slug, model_id) — kemunculan terakhir menang untuk
 * isinya, urutan kemunculan pertama dipertahankan.
 */
export function prepareModelDbRecords(
    models: ProviderModel[],
    fetchedAt: string,
): PreparedModelRecords {
    const byKey = new Map<string, { model: ProviderModel; record: ModelDbRecord }>();
    let duplicateCount = 0;
    let skippedInvalidCount = 0;

    for (const model of models) {
        if (!isValidModelId(model?.modelId) || !model.providerSlug) {
            skippedInvalidCount += 1;
            continue;
        }
        const modelId = model.modelId.trim();
        const key = `${model.providerSlug}\u0000${modelId}`;
        if (byKey.has(key)) duplicateCount += 1;
        byKey.set(key, {
            model: { ...model, modelId },
            record: {
                provider_slug: model.providerSlug,
                provider_name: model.providerName,
                model_id: modelId,
                display_name: model.displayName || modelId,
                enabled: model.enabled,
                capabilities: model.capabilities,
                pricing: model.pricing,
                raw: model.raw,
                last_fetched_at: fetchedAt,
                is_custom: false,
            },
        });
    }

    const entries = [...byKey.values()];
    return {
        records: entries.map((e) => e.record),
        models: entries.map((e) => e.model),
        duplicateCount,
        skippedInvalidCount,
    };
}

export function chunkArray<T>(items: T[], chunkSize: number = MODEL_STORAGE_CHUNK_SIZE): T[][] {
    const size = Math.max(1, Math.floor(chunkSize) || MODEL_STORAGE_CHUNK_SIZE);
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

/**
 * Rencanakan cleanup: model existing non-custom yang tidak ada di set baru
 * adalah basi. Dihapus per chunk memakai .in('model_id', chunk) — jangan
 * pernah merakit string in(...) manual, model_id bisa mengandung koma/slash.
 */
export function planStaleModelCleanup(
    existingModelIds: string[],
    newModelIds: string[],
    chunkSize: number = MODEL_STORAGE_CHUNK_SIZE,
): string[][] {
    const keep = new Set(newModelIds.map((id) => id.trim()));
    const stale = [...new Set(existingModelIds)].filter((id) => !keep.has(id));
    return chunkArray(stale, chunkSize);
}

interface PostgrestLikeError {
    code?: string;
    message?: string;
    details?: string;
    hint?: string;
}

/**
 * Terjemahkan error PostgREST/Postgres menjadi pesan Bahasa Indonesia yang
 * menyebut sebab + tindakan. Kasus terpenting: kolom is_custom/is_active
 * belum ada di Supabase (migrasi lokal 007 tidak pernah dibuat versi
 * Supabase-nya) — pesannya harus menyebut file migrasi yang perlu dijalankan.
 */
export function describeModelStorageError(error: unknown): string {
    const err = (error ?? {}) as PostgrestLikeError;
    const code = err.code ?? '';
    const message = err.message ?? (error instanceof Error ? error.message : String(error ?? ''));

    const missingColumn =
        code === 'PGRST204' ||
        code === '42703' ||
        /column .* does not exist/i.test(message) ||
        /could not find the '.*' column/i.test(message);
    if (missingColumn) {
        return (
            'Gagal menyimpan model: kolom is_custom/is_active belum ada di tabel ' +
            'ai_provider_models Supabase. Jalankan migrasi ' +
            `${AI_PROVIDER_MODELS_MIGRATION_FILE} di SQL Editor Supabase, lalu coba Ambil Model lagi.`
        );
    }
    if (code === '23505' || /duplicate key/i.test(message)) {
        return 'Gagal menyimpan model: ada model_id duplikat dari provider yang bentrok dengan data existing.';
    }
    if (code === '42501' || /row-level security/i.test(message)) {
        return 'Gagal menyimpan model: izin database menolak penulisan ke ai_provider_models (RLS). Periksa service role key.';
    }
    if (code === '42P01' || /relation .* does not exist/i.test(message)) {
        return 'Gagal menyimpan model: tabel ai_provider_models belum ada di Supabase. Jalankan migrasi supabase-schema/20260601_ai_provider_models.sql lalu ' +
            `${AI_PROVIDER_MODELS_MIGRATION_FILE}.`;
    }
    return `Gagal menyimpan model ke database: ${message || 'error tidak dikenal'}`;
}

/** Bentuk minimal client Supabase yang dipakai helper ini (mudah di-mock). */
export interface ModelStorageClient {
    from(table: string): {
        upsert(
            records: ModelDbRecord[],
            options: { onConflict: string },
        ): PromiseLike<{ error: PostgrestLikeError | null }>;
        select(columns: string): {
            eq(column: string, value: unknown): {
                eq(column: string, value: unknown): {
                    range(from: number, to: number): PromiseLike<{
                        data: Array<{ model_id: string }> | null;
                        error: PostgrestLikeError | null;
                    }>;
                };
            };
        };
        delete(): {
            eq(column: string, value: unknown): {
                eq(column: string, value: unknown): {
                    in(column: string, values: string[]): PromiseLike<{ error: PostgrestLikeError | null }>;
                };
            };
        };
    };
}

export interface StoreFetchedModelsResult extends PreparedModelRecords {
    upsertedCount: number;
    chunkCount: number;
}

/**
 * Simpan model hasil fetch: dedupe + validasi, lalu upsert per chunk.
 * Melempar Error berpesan Bahasa Indonesia spesifik bila ada chunk gagal;
 * chunk yang sudah berhasil tetap tersimpan (upsert idempotent, aman diulang).
 */
export async function storeFetchedModels(
    client: ModelStorageClient,
    models: ProviderModel[],
    fetchedAt: string,
): Promise<StoreFetchedModelsResult> {
    const prepared = prepareModelDbRecords(models, fetchedAt);
    const chunks = chunkArray(prepared.records);

    for (const [index, chunk] of chunks.entries()) {
        const { error } = await client
            .from('ai_provider_models')
            .upsert(chunk, { onConflict: 'provider_slug,model_id' });
        if (error) {
            throw new Error(
                `${describeModelStorageError(error)} ` +
                `(gagal di batch ${index + 1} dari ${chunks.length}, ${chunk.length} model)`,
            );
        }
    }

    return { ...prepared, upsertedCount: prepared.records.length, chunkCount: chunks.length };
}

/**
 * Hapus model non-custom provider ini yang sudah tidak dikembalikan provider.
 * Existing dibaca per halaman, stale dihitung lokal, dihapus per chunk via
 * .in() agar model_id ber-slash/koma aman. Model custom tidak pernah disentuh.
 */
export async function cleanupStaleModels(
    client: ModelStorageClient,
    providerSlug: string,
    newModelIds: string[],
): Promise<{ deletedCount: number }> {
    const pageSize = 1000;
    const existingIds: string[] = [];
    for (let from = 0; ; from += pageSize) {
        const { data, error } = await client
            .from('ai_provider_models')
            .select('model_id')
            .eq('provider_slug', providerSlug)
            .eq('is_custom', false)
            .range(from, from + pageSize - 1);
        if (error) throw new Error(describeModelStorageError(error));
        const rows = data ?? [];
        existingIds.push(...rows.map((row) => row.model_id));
        if (rows.length < pageSize) break;
    }

    const staleChunks = planStaleModelCleanup(existingIds, newModelIds);
    let deletedCount = 0;
    for (const chunk of staleChunks) {
        const { error } = await client
            .from('ai_provider_models')
            .delete()
            .eq('provider_slug', providerSlug)
            .eq('is_custom', false)
            .in('model_id', chunk);
        if (error) throw new Error(describeModelStorageError(error));
        deletedCount += chunk.length;
    }
    return { deletedCount };
}
