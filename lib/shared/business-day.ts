// ============================================================
// lib/shared/business-day.ts
// Definisi hari bisnis KR — DUA versi, keduanya sah (keputusan Angga):
//   hotel_day    (DEFAULT): 12.00 WIB – 12.00 WIB berikutnya (closing hotel)
//   calendar_day          : 00.00 WIB – 00.00 WIB berikutnya
// Label tanggal bisnis = tanggal MULAI jendela. Contoh mode hotel_day:
// check-in 02.00 dini hari 30 Des masuk tanggal bisnis 29 Des, karena
// jendelanya mulai 29 Des 12.00. Fullday 13.00–12.00 adalah produk
// "malam tanggal mulai".
// WIB tetap UTC+7 tanpa DST, jadi aritmetika offset tetap aman di sini.
// ============================================================

export type BusinessDayMode = 'hotel_day' | 'calendar_day';

export const DEFAULT_BUSINESS_DAY_MODE: BusinessDayMode = 'hotel_day';

/** Default jam closing hari bisnis; nilai aktif diatur di Pengaturan (app_settings.closing_hour). */
export const DEFAULT_CLOSING_HOUR = 12;
/** Jam dalam sehari — definisi tetap, bukan parameter operator. */
export const HOURS_PER_DAY = 24;

export function businessDayLabel(mode: BusinessDayMode, closingHour: number = DEFAULT_CLOSING_HOUR): string {
    const hh = String(closingHour).padStart(2, '0');
    return mode === 'hotel_day'
        ? `Hari Bisnis ${hh}.00–${hh}.00`
        : 'Hari Kalender 00.00–00.00';
}

export const BUSINESS_DAY_LABELS: Record<BusinessDayMode, string> = {
    hotel_day: businessDayLabel('hotel_day'),
    calendar_day: businessDayLabel('calendar_day'),
};

const WIB_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

export function boundaryHour(mode: BusinessDayMode, closingHour: number = DEFAULT_CLOSING_HOUR): number {
    return mode === 'hotel_day' ? closingHour : 0;
}

function pad(n: number): string {
    return String(n).padStart(2, '0');
}

/** Tanggal bisnis (YYYY-MM-DD) dari sebuah instant, label = tanggal mulai jendela. */
export function businessDateOf(instant: Date, mode: BusinessDayMode, closingHour: number = DEFAULT_CLOSING_HOUR): string {
    const shifted = new Date(instant.getTime() + WIB_OFFSET_MS - boundaryHour(mode, closingHour) * 3_600_000);
    return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

/** Jendela [start, endExclusive) untuk satu tanggal bisnis. */
export function businessWindow(businessDate: string, mode: BusinessDayMode, closingHour: number = DEFAULT_CLOSING_HOUR): { start: Date; endExclusive: Date } {
    const [y, m, d] = businessDate.split('-').map(Number);
    const startMs = Date.UTC(y, m - 1, d, boundaryHour(mode, closingHour)) - WIB_OFFSET_MS;
    return { start: new Date(startMs), endExclusive: new Date(startMs + DAY_MS) };
}

export interface StaySegment {
    businessDate: string;
    /** Jam terjual di jendela ini (pecahan jam, hasil potong di batas). */
    hours: number;
}

/**
 * Potong rentang inap [checkin, checkout) per hari bisnis.
 * Stay yang melewati batas 12.00 (hotel) / 00.00 (kalender) terbagi
 * proporsional; total jam segmen = durasi stay.
 */
export function splitStayByBusinessDay(
    checkin: Date,
    checkout: Date,
    mode: BusinessDayMode,
    closingHour: number = DEFAULT_CLOSING_HOUR,
): StaySegment[] {
    if (!(checkout.getTime() > checkin.getTime())) return [];
    const segments: StaySegment[] = [];
    let cursor = checkin.getTime();
    while (cursor < checkout.getTime()) {
        const date = businessDateOf(new Date(cursor), mode, closingHour);
        const { endExclusive } = businessWindow(date, mode, closingHour);
        const segEnd = Math.min(endExclusive.getTime(), checkout.getTime());
        segments.push({ businessDate: date, hours: (segEnd - cursor) / 3_600_000 });
        cursor = segEnd;
    }
    return segments;
}

/** Okupansi jam-unit satu unit/hari: jam terjual dari 24 jam tersedia. */
export function unitDayOccupancyPct(soldHours: number, availableHours = HOURS_PER_DAY): number {
    if (availableHours <= 0) return 0;
    return Math.min(100, Math.round((soldHours / availableHours) * 10000) / 100);
}
