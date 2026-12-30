'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Check, X } from 'lucide-react';

export type ToastType = 'success' | 'error';

export interface ToastItem {
    id: number;
    type: ToastType;
    text: string;
}

/** Berapa lama toast tampil sebelum hilang sendiri (ms). Error lebih lama agar sempat dibaca. */
export function toastDuration(type: ToastType): number {
    return type === 'error' ? 6000 : 4000;
}

const PENDING_TOAST_KEY = 'kr-pending-toast';

/**
 * Antrikan toast untuk ditampilkan setelah halaman reload
 * (mis. simpan Pengaturan yang me-reload halaman agar tema/mode baru berlaku).
 */
export function queueToastAfterReload(type: ToastType, text: string): void {
    try {
        sessionStorage.setItem(PENDING_TOAST_KEY, JSON.stringify({ type, text }));
    } catch {
        // sessionStorage tidak tersedia: toast sebelum reload tetap tampil.
    }
}

export function parsePendingToast(raw: string | null): { type: ToastType; text: string } | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if ((parsed?.type === 'success' || parsed?.type === 'error') && typeof parsed?.text === 'string' && parsed.text) {
            return { type: parsed.type, text: parsed.text };
        }
    } catch {
        return null;
    }
    return null;
}

interface ToastApi {
    success: (text: string) => void;
    error: (text: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
    const ctx = useContext(ToastContext);
    if (!ctx) throw new Error('useToast harus dipakai di dalam ToastProvider');
    return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const nextId = useRef(1);
    const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

    const dismiss = useCallback((id: number) => {
        setToasts(prev => prev.filter(t => t.id !== id));
        const timer = timers.current.get(id);
        if (timer) {
            clearTimeout(timer);
            timers.current.delete(id);
        }
    }, []);

    const push = useCallback((type: ToastType, text: string) => {
        const id = nextId.current++;
        setToasts(prev => [...prev.slice(-2), { id, type, text }]);
        timers.current.set(id, setTimeout(() => dismiss(id), toastDuration(type)));
    }, [dismiss]);

    const api = useRef<ToastApi>({
        success: (text) => push('success', text),
        error: (text) => push('error', text),
    });

    // Tampilkan toast yang diantrikan sebelum reload, sekali saja.
    useEffect(() => {
        try {
            const pending = parsePendingToast(sessionStorage.getItem(PENDING_TOAST_KEY));
            if (pending) {
                sessionStorage.removeItem(PENDING_TOAST_KEY);
                push(pending.type, pending.text);
            }
        } catch {
            // abaikan
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <ToastContext.Provider value={api.current}>
            {children}
            <div
                aria-live="polite"
                className="pointer-events-none fixed right-4 top-4 z-[100] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2"
            >
                {toasts.map(toast => (
                    <div
                        key={toast.id}
                        role={toast.type === 'error' ? 'alert' : 'status'}
                        className={`animate-fade-in pointer-events-auto flex items-start gap-2 rounded-lg border p-3 shadow-lg ${toast.type === 'success'
                            ? 'border-green-200 bg-green-50 text-green-800'
                            : 'border-red-200 bg-red-50 text-red-800'
                            }`}
                    >
                        {toast.type === 'success' ? (
                            <Check className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        ) : (
                            <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        )}
                        <p className="flex-1 text-sm">{toast.text}</p>
                        <button
                            type="button"
                            onClick={() => dismiss(toast.id)}
                            aria-label="Tutup notifikasi"
                            className="flex-shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}
