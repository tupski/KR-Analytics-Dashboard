import { describe, expect, it } from 'vitest';
import {
    MODEL_STORAGE_CHUNK_SIZE,
    cleanupStaleModels,
    describeModelStorageError,
    isValidModelId,
    planStaleModelCleanup,
    prepareModelDbRecords,
    storeFetchedModels,
    type ModelStorageClient,
} from '@/lib/ai/modelStorage';
import type { ProviderModel } from '@/types/ai-models';

function model(modelId: string, overrides: Partial<ProviderModel> = {}): ProviderModel {
    return {
        providerSlug: 'openai-compatible',
        providerName: 'OpenAI Compatible',
        modelId,
        displayName: modelId,
        enabled: true,
        raw: { id: modelId },
        ...overrides,
    };
}

/** 311 model seperti respons provider OpenAI Compatible, ID ber-slash. */
function providerModels(count = 311): ProviderModel[] {
    return Array.from({ length: count }, (_, i) => model(`kr/model-${i}`));
}

function mockClient(options: {
    existingIds?: string[];
    upsertError?: { code?: string; message: string } | null;
} = {}) {
    const upsertCalls: Array<{ size: number; onConflict: string }> = [];
    const deleteCalls: string[][] = [];
    const existing = options.existingIds ?? [];

    const client: ModelStorageClient = {
        from: () => ({
            upsert: (records, opts) => {
                upsertCalls.push({ size: records.length, onConflict: opts.onConflict });
                return Promise.resolve({ error: options.upsertError ?? null });
            },
            select: () => ({
                eq: () => ({
                    eq: () => ({
                        range: (from, to) =>
                            Promise.resolve({
                                data: existing.slice(from, to + 1).map((model_id) => ({ model_id })),
                                error: null,
                            }),
                    }),
                }),
            }),
            delete: () => ({
                eq: () => ({
                    eq: () => ({
                        in: (_column, values) => {
                            deleteCalls.push([...values]);
                            return Promise.resolve({ error: null });
                        },
                    }),
                }),
            }),
        }),
    };
    return { client, upsertCalls, deleteCalls };
}

describe('prepareModelDbRecords', () => {
    it('dedupe model_id duplikat agar satu duplikat tidak menggagalkan batch', () => {
        const prepared = prepareModelDbRecords(
            [model('kr/a'), model('kr/b'), model('kr/a', { displayName: 'A baru' })],
            '2026-12-30T00:00:00.000Z',
        );
        expect(prepared.records).toHaveLength(2);
        expect(prepared.duplicateCount).toBe(1);
        expect(prepared.records[0].display_name).toBe('A baru');
        expect(prepared.records[0].is_custom).toBe(false);
    });

    it('melewati ID tidak valid, ID ber-slash tetap sah', () => {
        const prepared = prepareModelDbRecords(
            [model('kr/claude-haiku-4.5'), model(''), model('   '), model('bad\nid')],
            '2026-12-30T00:00:00.000Z',
        );
        expect(prepared.records.map((r) => r.model_id)).toEqual(['kr/claude-haiku-4.5']);
        expect(prepared.skippedInvalidCount).toBe(3);
        expect(isValidModelId('openai/gpt-4o:extended')).toBe(true);
        expect(isValidModelId('')).toBe(false);
    });
});

describe('storeFetchedModels', () => {
    it('311 model di-upsert per chunk 100, bukan satu batch raksasa', async () => {
        const { client, upsertCalls } = mockClient();
        const result = await storeFetchedModels(client, providerModels(311), '2026-12-30T00:00:00.000Z');
        expect(result.upsertedCount).toBe(311);
        expect(upsertCalls.map((c) => c.size)).toEqual([100, 100, 100, 11]);
        expect(upsertCalls.every((c) => c.onConflict === 'provider_slug,model_id')).toBe(true);
        expect(MODEL_STORAGE_CHUNK_SIZE).toBe(100);
    });

    it('311 model + duplikat + ID invalid tetap tersimpan yang valid', async () => {
        const { client, upsertCalls } = mockClient();
        const models = [...providerModels(311), model('kr/model-0'), model('')];
        const result = await storeFetchedModels(client, models, '2026-12-30T00:00:00.000Z');
        expect(result.upsertedCount).toBe(311);
        expect(result.duplicateCount).toBe(1);
        expect(result.skippedInvalidCount).toBe(1);
        expect(upsertCalls).toHaveLength(4);
    });

    it('kolom is_custom belum ada di Supabase → pesan menyebut file migrasi', async () => {
        const { client } = mockClient({
            upsertError: {
                code: 'PGRST204',
                message: "Could not find the 'is_custom' column of 'ai_provider_models' in the schema cache",
            },
        });
        await expect(
            storeFetchedModels(client, providerModels(3), '2026-12-30T00:00:00.000Z'),
        ).rejects.toThrow(/20261230_ai_provider_models_custom_flag\.sql/);
    });
});

describe('cleanupStaleModels', () => {
    it('menghapus hanya model basi, per chunk, ID ber-slash aman via .in()', async () => {
        const stale = Array.from({ length: 150 }, (_, i) => `lama/model-${i}`);
        const { client, deleteCalls } = mockClient({
            existingIds: ['kr/model-0', 'kr/model-1', ...stale],
        });
        const result = await cleanupStaleModels(client, 'openai-compatible', ['kr/model-0', 'kr/model-1']);
        expect(result.deletedCount).toBe(150);
        expect(deleteCalls.map((c) => c.length)).toEqual([100, 50]);
        expect(deleteCalls.flat()).toContain('lama/model-149');
        expect(deleteCalls.flat()).not.toContain('kr/model-0');
    });

    it('planStaleModelCleanup tidak menghapus model yang masih ada', () => {
        expect(planStaleModelCleanup(['a/b', 'c'], ['a/b'])).toEqual([['c']]);
        expect(planStaleModelCleanup(['a/b'], ['a/b'])).toEqual([]);
    });
});

describe('describeModelStorageError', () => {
    it('pesan spesifik Bahasa Indonesia, tidak generik', () => {
        expect(describeModelStorageError({ code: '42703', message: 'column "is_custom" does not exist' }))
            .toMatch(/is_custom\/is_active belum ada/);
        expect(describeModelStorageError({ code: '23505', message: 'duplicate key value' }))
            .toMatch(/duplikat/);
        expect(describeModelStorageError({ message: 'boom' })).toContain('boom');
    });
});
