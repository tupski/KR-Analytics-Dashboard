-- ============================================================
-- KR Analytics — Supabase migration 20261230
-- Add is_custom and is_active columns to ai_provider_models
--
-- Kenapa: kode (fetch-models route + ai-actions custom model) menulis
-- is_custom/is_active ke ai_provider_models di Supabase, tetapi migrasi
-- kolomnya selama ini hanya ada sebagai migrasi Postgres lokal
-- (db/migrations/007-ai-models-custom-flag.sql). Di Supabase kolomnya
-- tidak ada, sehingga "Ambil Model" gagal menyimpan dengan error
-- kolom tidak ditemukan.
--
-- CARA JALANKAN (manual, sekali saja): paste file ini di Supabase
-- Dashboard → SQL Editor → Run. Idempotent: aman dijalankan ulang.
-- ============================================================

ALTER TABLE "public"."ai_provider_models"
    ADD COLUMN IF NOT EXISTS "is_custom" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "is_active" BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN "public"."ai_provider_models"."is_custom" IS
    'True if this model was added manually by the user (not fetched from provider API)';

COMMENT ON COLUMN "public"."ai_provider_models"."is_active" IS
    'True if this model is currently active/visible in the UI';

CREATE INDEX IF NOT EXISTS "idx_ai_provider_models_is_custom"
    ON "public"."ai_provider_models" ("is_custom");

CREATE INDEX IF NOT EXISTS "idx_ai_provider_models_provider_custom"
    ON "public"."ai_provider_models" ("provider_slug", "is_custom");
