import AIChatFullscreen from '@/components/ai/AIChatFullscreen';

/**
 * /chat — halaman KR·AI dalam keadaan draft.
 * Membuka halaman ini TIDAK membuat percakapan baru; baris percakapan
 * hanya dibuat saat pesan pertama dikirim, lalu URL berpindah ke
 * /chat/[id]. Sebelumnya halaman ini redirect ke id acak ?new=1 setiap
 * dibuka sehingga "Percakapan baru" kosong menumpuk di riwayat.
 */
export default function ChatIndexPage() {
    return <AIChatFullscreen />;
}
