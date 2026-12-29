-- 009: Okupansi jam-unit per hari bisnis, DUA mode sekaligus.
-- hotel_day (default): jendela 12.00–12.00 WIB; calendar_day: 00.00–00.00 WIB.
-- Label business_date = tanggal MULAI jendela.
-- sold_hours = jam terjual hasil potong rentang inap di batas jendela
-- (transit 3 jam = 3, bukan 1 hari penuh seperti room-day lama).
-- turn_count = jumlah stay yang check-in di jendela ini.
-- revenue = omset stay dialokasikan proporsional jam segmen / durasi stay.
-- Jam tersedia tidak disimpan: denominator = unit aktif x 24 di lapisan baca
-- (nomor_kamar mirror), supaya perubahan jumlah unit tidak membekukan sejarah.
CREATE TABLE IF NOT EXISTS analytics_occupancy_hours (
    business_date       DATE NOT NULL,
    mode                VARCHAR(20) NOT NULL,
    closing_hour        SMALLINT NOT NULL DEFAULT 12,
    apartment_location  VARCHAR(255) NOT NULL,
    room_number         VARCHAR(255) NOT NULL,
    sold_hours          NUMERIC(10,4) NOT NULL DEFAULT 0,
    turn_count          INTEGER NOT NULL DEFAULT 0,
    revenue             NUMERIC(15,2) NOT NULL DEFAULT 0,
    computed_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_date, mode, closing_hour, apartment_location, room_number)
);
CREATE INDEX IF NOT EXISTS idx_occupancy_hours_mode_date
    ON analytics_occupancy_hours (mode, business_date);
