# Arisca POS — Kasmini Stok (`v2.5.0`)

<p align="center">
  <strong>Aplikasi Kasir, Manajemen Stok, Pembukuan, Anti-Fraud &amp; Asisten Pajak UMKM Lintas Platform</strong><br />
  Android (APK) • Desktop (Windows / macOS) • Web Offline-First (PWA)
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-2.5.0-134E3E?style=flat-square" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-Cargo%20Workspace%20(11%20Crates)-DEA584?style=flat-square&logo=rust&logoColor=white" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-v2-24C8D8?style=flat-square&logo=tauri&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-19%20%2B%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black" />
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-003B57?style=flat-square&logo=sqlite&logoColor=white" />
  <img alt="Tests" src="https://img.shields.io/badge/Tests-27%20Rust%20%2B%2013%20Web%20Passing-1F7A5A?style=flat-square" />
</p>

---

**Arisca POS** adalah sistem *Point of Sale* (POS) *offline-first* yang dirancang khusus untuk operasional harian toko ritel & grosir (**Toko Plastik Arisca**). Antarmuka kasirnya dibuat ringkas, cepat, dan ramah pengguna dengan **Material Design 3**, sementara mesin di belakangnya dibangun di atas **Rust**, **SQLite WAL**, dan **Tauri v2** dengan kontrol keamanan, audit *hash-chain* anti-manipulasi, serta kepatuhan pajak UMKM Indonesia.

---

## Fitur Unggulan

### 1. Kasir Cepat, Split Payment & Struk WhatsApp
- **Pencarian & Scan Instan**: Cari berdasarkan nama barang, kode SKU (`BRG-001`), atau scan barcode lewat **Kamera HP** & **USB HID Barcode Scanner**.
- **Pembayaran Fleksibel**: Tunai, QRIS, Transfer Bank, **Bayar Campuran (Split Payment)**, **Tunda Nota**, serta pencatatan **Bon / Cicilan Piutang** per pelanggan.
- **Cetak & Bagikan Struk**:
  - Cetak thermal **ESC/POS 58mm / 80mm** via Bluetooth maupun **Android Native PrintManager**.
  - Bagikan struk sebagai **gambar PNG beresolusi tinggi langsung ke WhatsApp pembeli** beserta pesan terima kasih toko.
- **Format Angka Konsisten**: Seluruh input & tampilan nominal otomatis terformat rapi (`Rp. 1,000,000`) dengan perataan `tabular-nums`, serta mendukung kuantitas desimal (mis. `0.5 kg`).

### 2. Manajemen Stok, Varian & Blind Stock Opname
- **Multi-Varian & Harga Grosir Bertingkat**: Mendukung produk bervarian (ukuran/warna/satuan berbeda) serta harga grosir otomatis per jumlah minimal pembelian (*tier* varian dan produk).
- **Blind Stock Opname**: Menyembunyikan angka stok komputer selama proses hitung fisik di rak agar hasil opname objektif, serta aman dipakai lintas kategori dan pencarian.
- **Dynamic Costing Engine (Khusus Pemilik)**: Hitung harga jual & margin bersih otomatis (`%` markup, `Rp` margin tetap, atau target *gross margin*), lengkap dengan batas lantai anti-rugi (*margin floor*).

### 3. Keamanan 4 Peran & Sistem Anti-Fraud
| Peran | Akses Utama | Batasan Ketat |
| :--- | :--- | :--- |
| **`OWNER`** *(Pemilik Toko)* | Akses penuh: modal, margin, persetujuan PIN/jarak jauh, staf, pajak, backup & *Mulai Toko Bersih* | — |
| **`KASIR`** | Buka/tutup shift, transaksi kasir, pelanggan, cetak struk & cicilan | Tidak melihat harga modal/laba; diskon > 5% & batal nota wajib PIN/izin Owner |
| **`ADMIN_STOK`** *(Gudang)* | Tambah/ubah barang, restok, barang rusak & *Blind Stock Opname* | *Zero-pricing*: tidak dapat melihat/mengubah harga modal & harga jual |
| **`ADMIN_KEUANGAN`** | Lihat 10 laporan bisnis, riwayat transaksi, pengeluaran & pajak | *Read-Only* di level UI maupun SQLite (`PRAGMA query_only`) |

- **Blind Shift Closing**: Kasir menghitung uang fisik laci tanpa melihat ekspektasi sistem; sistem mendeteksi selisih kas (*shortage/overage*) secara akurat termasuk untuk *split payment*, DP, dan pelunasan piutang.
- **Immutable Audit Logs**: Catatan aktivitas penting dilindungi trigger database anti-ubah/hapus dan dirangkai dengan **SHA-256 Hash Chain**.

### 4. 10 Laporan Bisnis & Asisten Pajak UMKM Indonesia
- **10 Modul Laporan**: Grafik Harian, Laba Rugi (P&L), Detail Transaksi, Produk Terjual, Kinerja Kasir & Shift, Stok & Valuasi Aset, Performa Kategori, Pelanggan & Piutang, Pengeluaran Operasional, dan Metode Pembayaran (ekspor CSV aman dari *formula injection* & Excel `.xlsx`).
- **Asisten Pajak Toko**:
  - **PPh Final UMKM 0,5% (PP 55/2022)**: Otomatis menghitung pembebasan omzet **Rp 500 Juta pertama** per tahun bagi Wajib Pajak Orang Pribadi.
  - **PPN PMK 131/2024**: Mendukung DPP Nilai Lain (11/12) maupun tarif penuh, rekap faktur PPN Masukan, pencatatan **NTPN**, serta ekspor **Coretax CSV** & cetak Kertas Kerja SPT.

### 5. Offline-First, Multi-Device LAN Sync & Go-Live Tools
- **Sinkronisasi LAN (`pos-sync-server`)**: Server sinkronisasi ringan berbasis Axum + SQLite dengan autentikasi **Bearer Token** dan *Outbox HLC* untuk sinkronisasi produk, stok, transaksi, dan approval antar perangkat kasir.
- **Backup/Restore `.db` & Mulai Toko Bersih**: Cadangkan database SQLite penuh (`.db`) dengan validasi integritas `PRAGMA quick_check`, serta fitur khusus Owner **Mulai Toko Bersih** untuk menghapus data simulasi sebelum hari pertama operasional.

---

## Arsitektur & Struktur Proyek

```text
POS/
├── apps/web/                     # Frontend React 19 + TypeScript + Vite 8 + Tailwind CSS v4
│   └── src/
│       ├── components/           # AppShell (M3 Nav), ModalDialog, ReceiptPreviewCard, ErrorBoundary
│       ├── features/             # Modul Kasir, Stok, Produk, Grosir, Laporan, Pajak, Pengaturan, Audit
│       ├── services/             # Transport (Tauri IPC & Web Offline), Enterprise, Tax, Printer/Scanner
│       ├── stores/               # Zustand State Management
│       └── utils/                # Formatter Rupiah/tanggal lokal, CSV sanitizer, receipt renderer
├── crates/                       # Rust Cargo Workspace (11 Crates)
│   ├── core_domain/              # RBAC 4 peran, JWT sesi, kalkulasi costing & pajak UMKM/PPN
│   ├── shared_audit/             # SHA-256 Hash Chain & detektor anomali
│   ├── infra_sqlite/             # Adapter SQLite terisolasi (RW vs RO) & logika anti-fraud
│   ├── module_sales/             # Shift tertutup, intersep diskon > 5%, & approval void
│   ├── module_stock/             # Mutasi stok beralasan wajib
│   ├── module_finance/           # Layanan laporan keuangan read-only
│   ├── module_owner/             # Persetujuan Owner & bulk reprice
│   ├── pos-core/                 # Harga grosir, HLC/ULID, & generator struk ESC/POS
│   ├── pos-db/                   # Repositori SQLite WAL + FTS5, outbox, backup & export Excel
│   └── pos-sync-server/          # Server sinkronisasi LAN (Axum + Bearer Token)
├── migrations/                   # Skema SQLite bertahap (0001 s.d. 0008)
├── src-tauri/                    # Shell native Tauri v2 (Android APK & Desktop)
├── scripts/                      # Script build & signing Android APK (build-android.sh)
└── docs/                         # Panduan Pemilik Toko & Arsitektur Teknis
```

---

## Dokumentasi Tambahan

- **[Panduan Pemilik & Operasional Toko](docs/PANDUAN_PEMILIK_DAN_OPERASIONAL_TOKO.md)** — Panduan penggunaan harian bagi Pemilik, Kasir, Staf Gudang, dan Keuangan.
- **[Arsitektur & Keamanan Sistem](docs/ARSITEKTUR_DAN_KEAMANAN_SISTEM.md)** — Penjelasan mendalam arsitektur 11 crate Rust, skema SQLite WAL, dan mekanisme keamanan.

---

## Pengembangan, Pengujian & Build

### Prasyarat
- **Rust**: `rustup` stabil terbaru
- **Node.js**: `>= 22.12` (atau `v24.x` LTS) & **pnpm** `>= 9`
- *(Opsional untuk Android)*: Android SDK + NDK + JDK 17

### Perintah Utama

```bash
# 1. Instal dependensi frontend
pnpm install

# 2. Jalankan seluruh pengujian Rust (27 unit & integration tests)
cargo test --workspace

# 3. Jalankan pengujian unit Web (13 Vitest tests) & cek TypeScript
pnpm test:web
pnpm build:web

# 4. Jalankan mode pengembangan Web Offline-First
pnpm dev:web

# 5. Build APK Android Release (aarch64) yang sudah ditandatangani
#    (Siapkan src-tauri/gen/android/keystore.properties terlebih dahulu)
./scripts/build-android.sh
```

---

## Panduan Singkat Go-Live Toko

1. **Login Awal Pemilik**: Pada instalasi baru, masuk menggunakan akun bawaan (`owner` / kata sandi `owner123` / PIN `123456`).
2. **Ganti Kredensial**: Segera ubah kata sandi & PIN Pemilik melalui **Pengaturan → Kelola Akun Karyawan & PIN Toko** atau **Ganti Password Akun Saya**, lalu buat akun Kasir/Staf Gudang.
3. **Mulai Toko Bersih**: Buka **Pengaturan → Cadangan Data → Mulai Toko Bersih (Hapus Data Contoh)** untuk membersihkan data simulasi sebelum transaksi pertama.
4. **Printer & Backup Rutin**: Hubungkan printer thermal di **Pengaturan → Printer** (izinkan Bluetooth pada Android 12+) dan lakukan backup `.db` secara berkala.
