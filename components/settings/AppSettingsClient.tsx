'use client';

import { useState, useRef } from 'react';
import { Save, Upload, X, Loader2, Check, AlertCircle } from 'lucide-react';
import { updateAppSettings, type AppSettings } from '@/app/(dashboard)/pengaturan/actions';
import { useAppSettings } from '@/lib/contexts/AppSettingsContext';

interface Props {
    initialSettings: AppSettings;
    mode: 'umum' | 'tampilan';
}

export default function AppSettingsClient({ initialSettings, mode }: Props) {
    const [settings, setSettings] = useState(initialSettings);
    const [saving, setSaving] = useState(false);
    const [uploadingLogo, setUploadingLogo] = useState(false);
    const [uploadingFavicon, setUploadingFavicon] = useState(false);
    const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    const logoInputRef = useRef<HTMLInputElement>(null);
    const faviconInputRef = useRef<HTMLInputElement>(null);

    const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (!file.type.startsWith('image/')) {
            setMessage({ type: 'error', text: 'File harus berupa gambar' });
            return;
        }

        if (file.size > 5 * 1024 * 1024) {
            setMessage({ type: 'error', text: 'Ukuran file maksimal 5MB' });
            return;
        }

        setUploadingLogo(true);
        setMessage(null);

        try {
            const formData = new FormData();
            formData.append('reqtype', 'fileupload');
            formData.append('fileToUpload', file);

            const response = await fetch('/api/upload/catbox', {
                method: 'POST',
                body: formData,
            });

            if (!response.ok) {
                const err = await response.json();
                throw new Error(err.error || 'Upload gagal');
            }

            const data = await response.json();
            setSettings(prev => ({ ...prev, logo_url: data.url }));
            setMessage({ type: 'success', text: 'Logo berhasil diupload' });
        } catch (error: any) {
            setMessage({ type: 'error', text: error.message || 'Gagal upload logo' });
        } finally {
            setUploadingLogo(false);
        }
    };

    const handleFaviconUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (!file.type.startsWith('image/')) {
            setMessage({ type: 'error', text: 'File harus berupa gambar' });
            return;
        }

        if (file.size > 2 * 1024 * 1024) {
            setMessage({ type: 'error', text: 'Ukuran file maksimal 2MB' });
            return;
        }

        setUploadingFavicon(true);
        setMessage(null);

        try {
            const formData = new FormData();
            formData.append('fileToUpload', file);

            const response = await fetch('/api/upload/catbox', {
                method: 'POST',
                body: formData,
            });

            if (!response.ok) {
                const err = await response.json();
                throw new Error(err.error || 'Upload gagal');
            }

            const data = await response.json();
            setSettings(prev => ({ ...prev, favicon_url: data.url }));
            setMessage({ type: 'success', text: 'Favicon berhasil diupload' });
        } catch (error: any) {
            setMessage({ type: 'error', text: error.message || 'Gagal upload favicon' });
        } finally {
            setUploadingFavicon(false);
        }
    };

    const { refresh: refreshAppSettings } = useAppSettings();

    const handleSave = async () => {
        setSaving(true);
        setMessage(null);

        try {
            const result = await updateAppSettings(settings);

            if (result.success) {
                refreshAppSettings();
                setMessage({ type: 'success', text: 'Pengaturan berhasil disimpan' });
                setTimeout(() => {
                    window.location.reload();
                }, 1500);
            } else {
                throw new Error(result.error || 'Gagal menyimpan');
            }
        } catch (error: any) {
            setMessage({ type: 'error', text: error.message || 'Gagal menyimpan pengaturan' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="space-y-6">
            {/* Message */}
            {message && (
                <div
                    className={`flex items-start gap-2 p-3 rounded-lg border ${message.type === 'success'
                        ? 'bg-green-50 border-green-200 text-green-800'
                        : 'bg-red-50 border-red-200 text-red-800'
                        }`}
                >
                    {message.type === 'success' ? (
                        <Check className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    ) : (
                        <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    )}
                    <p className="text-sm">{message.text}</p>
                </div>
            )}

            {/* ── Mode: Umum ── */}
            {mode === 'umum' && (
                <>
                    {/* App Name */}
                    <div>
                        <label htmlFor="app_name" className="block text-sm font-medium text-gray-700 mb-1.5">
                            Nama Aplikasi
                        </label>
                        <input
                            id="app_name"
                            type="text"
                            value={settings.app_name}
                            onChange={(e) => setSettings(prev => ({ ...prev, app_name: e.target.value }))}
                            placeholder="Kakarama Room Analytics"
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        />
                        <p className="text-xs text-gray-500 mt-1">Nama ini akan ditampilkan di sidebar dan header</p>
                    </div>

                    {/* Logo */}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1.5">Logo Aplikasi</label>
                        <div className="flex items-start gap-3">
                            {settings.logo_url && (
                                <div className="relative">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={settings.logo_url}
                                        alt="Logo"
                                        className="w-20 h-20 object-contain border border-gray-200 rounded-lg bg-white"
                                    />
                                    <button
                                        onClick={() => setSettings(prev => ({ ...prev, logo_url: null }))}
                                        className="absolute -top-2 -right-2 w-5 h-5 bg-red-500 hover:bg-red-600 text-white rounded-full flex items-center justify-center"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </div>
                            )}
                            <div className="flex-1">
                                <input
                                    ref={logoInputRef}
                                    type="file"
                                    accept="image/*"
                                    onChange={handleLogoUpload}
                                    className="hidden"
                                />
                                <button
                                    onClick={() => logoInputRef.current?.click()}
                                    disabled={uploadingLogo}
                                    className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50"
                                >
                                    {uploadingLogo ? (
                                        <>
                                            <Loader2 className="w-4 h-4 animate-spin" />
                                            <span>Uploading...</span>
                                        </>
                                    ) : (
                                        <>
                                            <Upload className="w-4 h-4" />
                                            <span>Upload Logo</span>
                                        </>
                                    )}
                                </button>
                                <p className="text-xs text-gray-500 mt-1">PNG, JPG, atau SVG. Maksimal 5MB.</p>
                            </div>
                        </div>
                    </div>

                    {/* Favicon */}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1.5">Favicon</label>
                        <div className="flex items-start gap-3">
                            {settings.favicon_url && (
                                <div className="relative">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={settings.favicon_url}
                                        alt="Favicon"
                                        className="w-12 h-12 object-contain border border-gray-200 rounded-lg bg-white"
                                    />
                                    <button
                                        onClick={() => setSettings(prev => ({ ...prev, favicon_url: null }))}
                                        className="absolute -top-2 -right-2 w-5 h-5 bg-red-500 hover:bg-red-600 text-white rounded-full flex items-center justify-center"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </div>
                            )}
                            <div className="flex-1">
                                <input
                                    ref={faviconInputRef}
                                    type="file"
                                    accept="image/*"
                                    onChange={handleFaviconUpload}
                                    className="hidden"
                                />
                                <button
                                    onClick={() => faviconInputRef.current?.click()}
                                    disabled={uploadingFavicon}
                                    className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50"
                                >
                                    {uploadingFavicon ? (
                                        <>
                                            <Loader2 className="w-4 h-4 animate-spin" />
                                            <span>Uploading...</span>
                                        </>
                                    ) : (
                                        <>
                                            <Upload className="w-4 h-4" />
                                            <span>Upload Favicon</span>
                                        </>
                                    )}
                                </button>
                                <p className="text-xs text-gray-500 mt-1">ICO, PNG 32x32 atau 16x16. Maksimal 2MB.</p>
                            </div>
                        </div>
                    </div>

                    {/* Report Period Mode */}
                    <div>
                        <label htmlFor="report_period_mode" className="block text-sm font-medium text-gray-700 mb-1.5">
                            Mode Periode Laporan
                        </label>
                        <p className="text-sm text-gray-500 mb-2">Pilih bagaimana sistem menghitung periode laporan harian.</p>
                        <select
                            id="report_period_mode"
                            value={settings.report_period_mode}
                            onChange={(e) => setSettings(prev => ({ ...prev, report_period_mode: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none bg-white"
                        >
                            <option value="hotel_day">12.00 - 12.00 hari berikutnya (default, closing hotel)</option>
                            <option value="calendar_day">00.00 - 00.00 hari berikutnya (kalender)</option>
                        </select>
                        <p className="text-xs text-gray-500 mt-1">Label tanggal = tanggal mulai jendela (check-in 02.00 masuk tanggal bisnis kemarin pada mode 12.00). Mengubah mode memengaruhi KPI, grafik okupansi jam-unit, dan laporan harian.</p>
                    </div>

                    {/* Jam Closing + Target Okupansi */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="closing_hour" className="block text-sm font-medium text-gray-700 mb-1.5">
                                Jam Closing Hari Bisnis
                            </label>
                            <select
                                id="closing_hour"
                                value={settings.closing_hour || '12'}
                                onChange={(e) => setSettings(prev => ({ ...prev, closing_hour: e.target.value }))}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none bg-white"
                            >
                                {Array.from({ length: 24 }, (_, h) => (
                                    <option key={h} value={String(h)}>{String(h).padStart(2, '0')}.00 WIB</option>
                                ))}
                            </select>
                            <p className="text-xs text-gray-500 mt-1">Batas hari bisnis mode hotel. Perubahan berlaku untuk hitungan berikutnya; mart 90 hari terakhir dihitung ulang siklus sync berikutnya.</p>
                        </div>
                        <div>
                            <label htmlFor="occupancy_target_pct" className="block text-sm font-medium text-gray-700 mb-1.5">
                                Target Okupansi Jam-Unit (%)
                            </label>
                            <input
                                id="occupancy_target_pct"
                                type="number" min="0" max="100"
                                value={settings.occupancy_target_pct || ''}
                                onChange={(e) => setSettings(prev => ({ ...prev, occupancy_target_pct: e.target.value }))}
                                placeholder="Kosong = tanpa garis target"
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none bg-white"
                            />
                            <p className="text-xs text-gray-500 mt-1">Garis target di grafik okupansi. Tidak ada target bawaan dari kode.</p>
                        </div>
                    </div>

                    {/* Timezone */}
                    <div>
                        <label htmlFor="timezone" className="block text-sm font-medium text-gray-700 mb-1.5">
                            Zona Waktu
                        </label>
                        <select
                            id="timezone"
                            value={settings.timezone}
                            onChange={(e) => setSettings(prev => ({ ...prev, timezone: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none bg-white"
                        >
                            <option value="Asia/Jakarta">Asia/Jakarta (WIB, UTC+7)</option>
                            <option value="Asia/Makassar">Asia/Makassar (WITA, UTC+8)</option>
                            <option value="Asia/Jayapura">Asia/Jayapura (WIT, UTC+9)</option>
                            <option value="Asia/Singapore">Asia/Singapore (UTC+8)</option>
                            <option value="Asia/Bangkok">Asia/Bangkok (UTC+7)</option>
                            <option value="UTC">UTC</option>
                        </select>
                        <p className="text-xs text-gray-500 mt-1">Zona waktu untuk laporan dan tampilan data.</p>
                    </div>
                </>
            )}

            {/* ── Mode: Tampilan ── */}
            {mode === 'tampilan' && (
                <>
                    {/* Primary Color */}
                    <div>
                        <label htmlFor="primary_color" className="block text-sm font-medium text-gray-700 mb-1.5">
                            Warna Tema Utama
                        </label>
                        <div className="flex items-center gap-3">
                            <input
                                id="primary_color"
                                type="color"
                                value={settings.primary_color}
                                onChange={(e) => setSettings(prev => ({ ...prev, primary_color: e.target.value }))}
                                className="w-16 h-10 border border-gray-300 rounded-lg cursor-pointer"
                            />
                            <input
                                type="text"
                                value={settings.primary_color}
                                onChange={(e) => setSettings(prev => ({ ...prev, primary_color: e.target.value }))}
                                placeholder="#2563eb"
                                className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono text-sm"
                            />
                        </div>
                        <p className="text-xs text-gray-500 mt-1">Warna ini akan digunakan untuk tombol, link, dan elemen UI utama</p>
                    </div>

                    {/* Sidebar Behavior */}
                    <div>
                        <label htmlFor="sidebar_behavior" className="block text-sm font-medium text-gray-700 mb-1.5">
                            Perilaku Sidebar
                        </label>
                        <select
                            id="sidebar_behavior"
                            value={settings.sidebar_behavior}
                            onChange={(e) => setSettings(prev => ({ ...prev, sidebar_behavior: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none bg-white"
                        >
                            <option value="default">Default (selalu tampil)</option>
                            <option value="collapse">Collapse (ikon saja saat diciutkan)</option>
                            <option value="hidden">Sembunyikan (toggle manual)</option>
                        </select>
                        <p className="text-xs text-gray-500 mt-1">Mengontrol bagaimana sidebar navigasi ditampilkan.</p>
                    </div>

                    {/* Compact Display */}
                    <div className="flex items-center justify-between py-2">
                        <div>
                            <label className="text-sm font-medium text-gray-700">Tampilan Kompak</label>
                            <p className="text-xs text-gray-500">Kurangi jarak dan ukuran elemen di dashboard</p>
                        </div>
                        <button
                            onClick={() => setSettings(prev => ({ ...prev, compact_display: prev.compact_display === 'true' ? 'false' : 'true' }))}
                            className={`relative w-11 h-6 rounded-full transition-colors ${settings.compact_display === 'true' ? 'bg-blue-600' : 'bg-gray-300'}`}
                        >
                            <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${settings.compact_display === 'true' ? 'translate-x-5' : ''}`} />
                        </button>
                    </div>
                </>
            )}

            {/* Save Button */}
            <div className="pt-4 border-t border-gray-200">
                <button
                    onClick={handleSave}
                    disabled={saving}
                    className="flex items-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors disabled:opacity-50"
                >
                    {saving ? (
                        <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Menyimpan...</span>
                        </>
                    ) : (
                        <>
                            <Save className="w-4 h-4" />
                            <span>Simpan Pengaturan</span>
                        </>
                    )}
                </button>
            </div>
        </div>
    );
}
