import { describe, expect, it } from 'vitest';
import { parsePendingToast, toastDuration } from '@/components/shared/toast';

describe('toast', () => {
    it('toast error tampil lebih lama dari sukses agar sempat dibaca', () => {
        expect(toastDuration('success')).toBeGreaterThan(0);
        expect(toastDuration('error')).toBeGreaterThan(toastDuration('success'));
    });

    it('parsePendingToast menerima toast valid dari antrian reload', () => {
        expect(parsePendingToast(JSON.stringify({ type: 'success', text: 'Pengaturan berhasil disimpan' })))
            .toEqual({ type: 'success', text: 'Pengaturan berhasil disimpan' });
        expect(parsePendingToast(JSON.stringify({ type: 'error', text: 'Jam Closing: harus 0–23' })))
            .toEqual({ type: 'error', text: 'Jam Closing: harus 0–23' });
    });

    it('parsePendingToast menolak isi kosong/rusak', () => {
        expect(parsePendingToast(null)).toBeNull();
        expect(parsePendingToast('')).toBeNull();
        expect(parsePendingToast('bukan json')).toBeNull();
        expect(parsePendingToast(JSON.stringify({ type: 'info', text: 'x' }))).toBeNull();
        expect(parsePendingToast(JSON.stringify({ type: 'success', text: '' }))).toBeNull();
    });
});
