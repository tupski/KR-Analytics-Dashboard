import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ensureConversationWithMessages,
    isEmptyConversation,
    listConversations,
    loadHistory,
} from '@/lib/ai/history';

const store = new Map<string, string>();

beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    });
    vi.stubGlobal('window', { dispatchEvent: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true })));
});

describe('KR·AI percakapan kosong', () => {
    it('pesan kosong tidak membuat baris percakapan', () => {
        expect(ensureConversationWithMessages('draft1', [])).toBeNull();
        expect(loadHistory().conversations).toHaveLength(0);
        expect(listConversations()).toHaveLength(0);
    });

    it('pesan pertama membuat percakapan dengan judul dari pesan', () => {
        const conv = ensureConversationWithMessages('draft1', [
            { role: 'user', content: 'bagaimana pendapatan kemarin?' },
        ]);
        expect(conv?.id).toBe('draft1');
        expect(conv?.title).toBe('Bagaimana pendapatan kemarin');
        expect(listConversations().map(c => c.id)).toEqual(['draft1']);
    });

    it('percakapan kosong lama disembunyikan dari riwayat, tidak dihapus', () => {
        store.set('kr-ai-history', JSON.stringify({
            activeId: 'kosong1',
            conversations: [
                { id: 'kosong1', title: 'Percakapan baru', messages: [], createdAt: 2, updatedAt: 2 },
                {
                    id: 'isi1', title: 'Pendapatan kemarin', createdAt: 1, updatedAt: 1,
                    messages: [{ role: 'user', content: 'halo' }],
                },
                // Stub remote: pesan belum dimuat tapi judul nyata, tetap tampil.
                { id: 'stub1', title: 'Omset Sky House', messages: [], createdAt: 3, updatedAt: 3 },
            ],
        }));
        expect(listConversations().map(c => c.id).sort()).toEqual(['isi1', 'stub1']);
        // Datanya masih ada, hanya tidak ditampilkan.
        expect(loadHistory().conversations).toHaveLength(3);
    });

    it('isEmptyConversation hanya untuk judul bawaan tanpa pesan', () => {
        expect(isEmptyConversation({ title: 'Percakapan baru', messages: [] })).toBe(true);
        expect(isEmptyConversation({ title: 'Judul nyata', messages: [] })).toBe(false);
        expect(isEmptyConversation({
            title: 'Percakapan baru',
            messages: [{ role: 'user', content: 'halo' }],
        })).toBe(false);
    });
});
