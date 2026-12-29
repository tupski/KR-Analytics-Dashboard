/**
 * Zod Validation Schemas for Server Actions
 *
 * Centralized validation schemas for all user inputs.
 * Separated from 'use server' files because Next.js only allows
 * async function exports from server action modules.
 */

import { z } from 'zod';
import { VALIDATION } from '@/lib/config/constants';

// ═══════════════════════════════════════════════════════════════════
// App Settings Validation
// ═══════════════════════════════════════════════════════════════════

/**
 * Logo/favicon boleh berupa URL absolut, path relatif lokal (mis. "/logo.png"
 * dari pengaturan lama), string kosong, atau null. Sebelumnya union URL/''
 * /null menolak path relatif dengan pesan generik "Invalid input" dan
 * menggagalkan seluruh simpan Pengaturan, termasuk ganti mode hari.
 */
const imageUrlSchema = (label: string) =>
    z
        .union([z.string(), z.null()])
        .refine(
            (value) =>
                value === null ||
                value === '' ||
                value.startsWith('/') ||
                /^https?:\/\/\S+$/.test(value),
            { message: `${label} harus berupa URL http(s) atau path lokal diawali "/"` },
        )
        .optional();

/** Boolean tersimpan sebagai string; terima juga boolean dan '1'/'0' lama. */
const booleanStringSchema = (label: string) =>
    z
        .union([z.boolean(), z.string()])
        .transform((value) => {
            if (typeof value === 'boolean') return value ? 'true' : 'false';
            const normalized = value.trim().toLowerCase();
            if (normalized === '1') return 'true';
            if (normalized === '0') return 'false';
            return normalized;
        })
        .pipe(z.enum(['true', 'false'] as const, { message: `${label} harus true atau false` }))
        .optional();

/** Enum string yang toleran spasi/kapital dari nilai tersimpan lama. */
const enumSchema = <T extends readonly [string, ...string[]]>(values: T, label: string) =>
    z
        .string()
        .transform((value) => value.trim().toLowerCase())
        .pipe(z.enum(values, { message: `${label} tidak valid (pilihan: ${values.join(', ')})` }))
        .optional();

/** Schema for validating app settings updates */
export const AppSettingsSchema = z.object({
    app_name: z
        .string()
        .min(VALIDATION.MIN_STRING_LENGTH, { message: 'Nama aplikasi tidak boleh kosong' })
        .max(VALIDATION.MAX_APP_NAME_LENGTH, { message: `Nama aplikasi maksimal ${VALIDATION.MAX_APP_NAME_LENGTH} karakter` })
        .optional(),
    logo_url: imageUrlSchema('URL logo'),
    favicon_url: imageUrlSchema('URL favicon'),
    primary_color: z
        .string()
        .regex(VALIDATION.HEX_COLOR_REGEX, { message: 'Format warna tidak valid (contoh: #2563eb)' })
        .optional(),
    report_period_mode: enumSchema(['calendar_day', 'hotel_day'] as const, 'Mode periode laporan'),
    closing_hour: z
        .union([z.string(), z.number()])
        .transform((value) => String(value).trim())
        .pipe(z.string().regex(/^([0-9]|1[0-9]|2[0-3])$/, { message: 'Jam closing harus 0–23' }))
        .optional(),
    occupancy_target_pct: z
        .union([z.string(), z.number(), z.null()])
        .transform((value) => (value === null ? '' : String(value).trim()))
        .pipe(z.string().regex(/^(100|[0-9]{1,2})?$/, { message: 'Target okupansi 0–100 atau kosong' }))
        .optional(),
    timezone: z
        .string()
        .min(1, { message: 'Timezone tidak boleh kosong' })
        .optional(),
    sidebar_behavior: enumSchema(['default', 'collapsed', 'auto', 'collapse', 'hidden'] as const, 'Perilaku sidebar'),
    compact_display: booleanStringSchema('Tampilan kompak'),
    // AI Insight settings
    ai_insight_enabled: booleanStringSchema('AI Insight aktif'),
    ai_insight_mode: enumSchema(['ai-only', 'fallback-only', 'ai-with-fallback'] as const, 'Mode AI Insight'),
    ai_insight_provider: z.string().optional(),
    ai_insight_model: z.string().optional(),
    ai_insight_cache_ttl_minutes: z
        .union([z.string(), z.number()])
        .transform((value) => String(value).trim())
        .pipe(z.string().regex(/^\d+$/, { message: 'Cache TTL harus berupa angka' }))
        .optional(),
    ai_insight_auto_refresh: booleanStringSchema('Auto-refresh AI Insight'),
    // System tab — chat history retention
    chat_history_retention_days: z.coerce
        .number()
        .int()
        .min(0, { message: 'Minimal 0 hari' })
        .max(365, { message: 'Maksimal 365 hari' })
        .optional(),
});

/** Type inferred from schema */
export type AppSettingsInput = z.infer<typeof AppSettingsSchema>;

// ═══════════════════════════════════════════════════════════════════
// AI Config Validation
// ═══════════════════════════════════════════════════════════════════

export const AIConfigSchema = z.object({
    provider: z.string().min(1, { message: 'Provider tidak boleh kosong' }),
    apiKey: z.string().min(1, { message: 'API key tidak boleh kosong' }),
    model: z.string().min(1, { message: 'Model tidak boleh kosong' }),
    baseUrl: z.string().url({ message: 'Base URL tidak valid' }).optional(),
    thinkingMode: z.enum(['auto', 'instant', 'thinking'] as const).optional(),
});

export type AIConfigInput = z.infer<typeof AIConfigSchema>;

// ═══════════════════════════════════════════════════════════════════
// Upload Validation
// ═══════════════════════════════════════════════════════════════════

export const CatboxUploadSchema = z.object({
    file: z.object({
        name: z.string(),
        size: z.number().max(20 * 1024 * 1024, { message: 'Ukuran file maksimal 20MB' }),
        type: z.string().regex(/^image\/(png|jpg|jpeg|gif|webp|svg)$/, { message: 'Format file tidak didukung' }),
    }),
});

export type CatboxUploadInput = z.infer<typeof CatboxUploadSchema>;

// ═══════════════════════════════════════════════════════════════════
// Validation Helpers
// ═══════════════════════════════════════════════════════════════════

export interface ValidationResult<T = unknown> {
    success: boolean;
    data?: T;
    error?: string;
    fieldErrors?: Record<string, string>;
}

/** Label Bahasa Indonesia per field, supaya error menyebut field-nya. */
const FIELD_LABELS: Record<string, string> = {
    app_name: 'Nama Aplikasi',
    logo_url: 'Logo Aplikasi',
    favicon_url: 'Favicon',
    primary_color: 'Warna Tema Utama',
    report_period_mode: 'Mode Periode Laporan',
    closing_hour: 'Jam Closing Hari Bisnis',
    occupancy_target_pct: 'Target Okupansi',
    timezone: 'Zona Waktu',
    sidebar_behavior: 'Perilaku Sidebar',
    compact_display: 'Tampilan Kompak',
    ai_insight_enabled: 'AI Insight Aktif',
    ai_insight_mode: 'Mode AI Insight',
    ai_insight_provider: 'Provider AI Insight',
    ai_insight_model: 'Model AI Insight',
    ai_insight_cache_ttl_minutes: 'Cache TTL AI Insight',
    ai_insight_auto_refresh: 'Auto-refresh AI Insight',
    chat_history_retention_days: 'Retensi Riwayat Chat',
};

/**
 * Validate input using a Zod schema.
 * Pesan error selalu menyebut field dalam Bahasa Indonesia, tidak pernah
 * pesan generik Zod seperti "Invalid input".
 */
export function validateInput<T>(
    schema: z.ZodType<T>,
    input: unknown,
): ValidationResult<T> {
    const result = schema.safeParse(input);

    if (!result.success) {
        const fieldErrors: Record<string, string> = {};

        for (const issue of result.error.issues) {
            const fieldName = issue.path.join('.') || 'unknown';
            if (fieldErrors[fieldName]) continue;
            const label = FIELD_LABELS[fieldName];
            fieldErrors[fieldName] = label ? `${label}: ${issue.message}` : issue.message;
        }

        const firstError = Object.values(fieldErrors)[0];
        return {
            success: false,
            error: firstError || 'Input tidak valid',
            fieldErrors,
        };
    }

    return { success: true, data: result.data };
}
