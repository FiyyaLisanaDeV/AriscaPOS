# Dokumentasi Arsitektur, Database & Keamanan Sistem — KASMINI STOK (v2.4.0)

Dokumen ini menjelaskan arsitektur perangkat lunak, struktur modular **11 Crate Rust Workspace**, mekanisme keamanan **Anti-Fraud & Isolasi Peran**, skema database **SQLite Offline-First**, protokol sinkronisasi, serta panduan kompilasi dan pengujian otomatis proyek **KASMINI STOK — ARISCA PLASTIK**.

---

## 1. Diagram Arsitektur Lintas Platform

```mermaid
flowchart TB
    subgraph UI["Frontend Web & Native Webview (React 19 + TypeScript + Tailwind v4)"]
        Store["Zustand Store + Deterministic NavHistory Stack"]
        Pages["15 Halaman Modul (Kasir, Stok, Modal, Pengawasan, Laporan, Pajak)"]
        Transport["PosTransport Abstraction Layer"]
    end

    subgraph Runtime["Dual Execution Runtime"]
        TauriIPC["Tauri v2 Native IPC Commands (src-tauri)"]
        WebOffline["WebOfflineTransport + Enterprise/Tax Local Engines"]
    end

    subgraph RustWorkspace["11-Crate Rust Cargo Workspace"]
        CoreDomain["core_domain (RBAC, JWT, Costing Engine, Tax Engine)"]
        SharedAudit["shared_audit (SHA-256 Hash Chain & Anomaly Detector)"]
        Modules["module_sales • module_stock • module_finance • module_owner"]
        InfraSqlite["infra_sqlite (RW Pool + Read-Only Pool PRAGMA query_only)"]
        PosCoreDb["pos-core (ESC/POS, HLC, ULID) • pos-db (FTS5, Outbox, XLSX)"]
    end

    subgraph SyncHub["Sinkronisasi Pusat / LAN (Opsional)"]
        SyncServer["pos-sync-server (Axum + SQLx SQLite)"]
    end

    Store --> Pages --> Transport
    Transport -->|Desktop Windows / Android APK| TauriIPC
    Transport -->|Browser / PWA Offline| WebOffline
    TauriIPC --> Modules
    Modules --> CoreDomain & SharedAudit & InfraSqlite & PosCoreDb
    PosCoreDb <-->|HTTP Push/Pull ULID Outbox + HLC| SyncServer
```

---

## 2. Rincian Tanggung Jawab 11 Crate Rust (`Cargo.toml`)

| Crate | Lokasi | Tanggung Jawab Teknis |
| :--- | :--- | :--- |
| **`core_domain`** | `crates/core_domain` | Definisi 4 peran ketat (`OWNER`, `KASIR`, `ADMIN_STOK`, `ADMIN_KEUANGAN`), penerbitan/verifikasi token sesi JWT (`jsonwebtoken` v12), mesin kalkulasi harga & grosir multi-dimensi (`VARIANT > PRODUCT > CATEGORY_UNIT > CATEGORY > UNIT > GLOBAL` + `min_qty`), serta mesin pajak Indonesia (`PP 55/2022` & `PMK 131/2024`). |
| **`shared_audit`** | `crates/shared_audit` | Perhitungan rantai hash kriptografis **SHA-256** (`prev_hash` + payload -> `row_hash`), verifikasi keutuhan berurutan (`verify_hash_chain`), serta aturan pendeteksi anomali kasir & laci kas. |
| **`infra_sqlite`** | `crates/infra_sqlite` | Penyedia dua kolam koneksi SQLite (`r2d2_sqlite`): kolam baca-tulis standar dan kolam khusus keuangan dengan `PRAGMA query_only = ON`, serta migrasi trigger `BEFORE UPDATE` / `BEFORE DELETE` `RAISE(ABORT)` pada `audit_logs` dan `stock_movements`. |
| **`module_sales`** | `crates/module_sales` | Validasi sesi kasir, pembukaan shift, intersepsi diskon manual `> 5%` (500 bps) ke antrean persetujuan pemilik, pembatalan transaksi berizin PIN/Remote, dan rekonsiliasi laci kas tertutup (*Blind Cash Closing*). |
| **`module_stock`** | `crates/module_stock` | Penegakan hak akses gudang: mewajibkan kode alasan (*Reason Code*) pada setiap perubahan stok, menolak keras upaya penetapan harga modal/jual oleh `ADMIN_STOK`, dan mencatat hasil *Blind Stock Opname*. |
| **`module_finance`** | `crates/module_finance` | Eksekusi kueri pelaporan keuangan, omzet, pengeluaran, dan rekap pajak menggunakan koneksi SQLite *read-only* murni. |
| **`module_owner`** | `crates/module_owner` | Pengelolaan patokan harga/untung pemilik, *bulk repricing*, persetujuan jarak jauh (*Remote Approval*) maupun verifikasi PIN Argon2id pemilik, serta manajemen akun staf. |
| **`pos-core`** | `crates/pos-core` | Utilitas murni lintas target (termasuk `wasm32`): Hybrid Logical Clock (HLC), pengenal terurut ULID, resolusi tier harga grosir, dan perender struk thermal ESC/POS 58mm (32 kolom) & 80mm (48 kolom). |
| **`pos-db`** | `crates/pos-db` | Penyimpanan utama transaksi POS berbasis SQLite WAL + pencarian cepat produk `FTS5`, pola *Transactional Outbox* untuk sinkronisasi offline, ekspor laporan `.xlsx` (`rust_xlsxwriter`), dan *online backup/restore*. |
| **`pos-sync-server`** | `crates/pos-sync-server` | Server HTTP asinkron (`axum` + `tokio` + `sqlx`) untuk menerima *push* event Outbox secara idempoten (berdasarkan `event_id` ULID) dan melayani *pull* perubahan lintas perangkat kasir. |
| **`src-tauri`** | `src-tauri` | Integrasi shell Tauri v2 (Windows & Android), registrasi seluruh perintah IPC, pemindai barcode kamera mobile, dan pencetakan printer thermal. |

---

## 3. Arsitektur Keamanan & Anti-Fraud (Defense in Depth)

1. **Isolasi Hak Akses Berlapis (UI + Transport + Rust Guard + SQLite Connection)**:
   - **`KASIR`**: Hanya memiliki izin `checkout`, `manage_customers`, dan `print_shipping_label`. Field `cost_price` dan `profit` disanitasi menjadi `null` sebelum meninggalkan lapisan data.
   - **`ADMIN_STOK`**: Hanya memiliki izin `manage_products` dan `manage_stock`. Lapisan backend maupun *Anti Price-Wiping Guard* pada transport memastikan penyimpanan barang oleh staf gudang tidak pernah menimpa `cost_price` maupun `sell_price` milik pemilik, serta barang baru berharga `Rp. 0` otomatis dikunci agar tidak bisa dijual di kasir sebelum diberi harga oleh pemilik.
   - **`ADMIN_KEUANGAN`**: Diisolasi pada koneksi SQLite dengan `PRAGMA query_only = ON` sehingga mustahil mengeksekusi `INSERT`, `UPDATE`, atau `DELETE` meskipun terjadi pemanggilan API paksa.
2. **Blind Counting pada Uang Laci & Stok Gudang**:
   - **Tutup Kasir Tertutup (*Blind Shift Close*)**: Kasir wajib menginput uang fisik di laci sebelum melihat ekspektasi kas sistem; kekurangan kas langsung memicu bendera peringatan `CASH_DRAWER_SHORTAGE`.
   - **Blind Stock Opname**: Halaman Stock Opname menyembunyikan stok komputer dan angka selisih selama proses penghitungan rak berlangsung, lalu baru menghasilkan ringkasan berita acara setelah disubmit.
3. **Catatan Audit Permanen (*Immutable Hash-Chained Audit Trail*)**:
   - Setiap baris `audit_logs` mengikat `seq_id`, `timestamp`, `user_id`, `action`, `old_value`, `new_value`, dan `prev_hash` ke dalam digest `SHA-256` (`row_hash`), serta dilindungi trigger database SQLite yang menolak operasi `UPDATE` dan `DELETE`.

---

## 4. Arsitektur Frontend & Standar UX (`apps/web`)

- **Format Mata Uang Seragam (`Rp. 1,000,000`)**:
  - Komponen reusable `src/components/CurrencyInput.tsx` menggunakan `formatRpInput` dan `parseRpInput` (`src/utils/format.ts`) untuk memformat angka secara *live* dengan tanda pemisah ribuan koma saat pengguna mengetik, sekaligus meneruskan nilai integer bersih ke state transaksi.
- **Deterministic Navigation History Stack (`navHistory`)**:
  - `src/stores/usePosStore.ts` menyimpan riwayat perpindahan rute unik aplikasi (mengabaikan `/login` dan mencegah duplikasi saat pengguna mengklik ulang menu aktif di Sidebar pada `HashRouter`), sehingga tombol kembali (`←`) di `src/components/PageHeader.tsx` selalu kembali tepat ke halaman sebelumnya.
- **Zero-Jitter Responsive Sidebar**:
  - `src/components/AppShell.tsx` memisahkan kontrol lebar eksplisit (`localStorage`) dari *floating tooltip* berbasis posisi tetap (`fixed`), menghilangkan pergeseran tata letak (*layout shift*) saat kursor melintasi tepi layar, serta otomatis mengecil pada lebar layar `< 1280px`.
- **Single-Column Top-Cart Cashier Layout**:
  - `src/features/pos-cashier/CashierPage.tsx` menggunakan tata letak vertikal terpusat (`max-w-4xl`) dengan panel hasil pencarian melayang (`absolute z-30`) dan menempatkan **Keranjang Transaksi** langsung di bagian atas pada ukuran layar mobile maupun desktop.

---

## 5. Spesifikasi Mesin Pajak Toko (`core_domain::tax` & `taxEngine.ts`)

1. **PPh Final UMKM 0,5% — PP Nomor 55 Tahun 2022**:
   - **Wajib Pajak Orang Pribadi (`UMKM_OP`)**: Melacak peredaran bruto kumulatif dari bulan Januari hingga Desember. Bagian omzet kumulatif sampai **Rp. 500,000,000** pertama bebas pajak (`0%`), dan hanya bagian yang melampaui ambang batas tersebut pada bulan berjalan yang dikenakan tarif `0,5%` (**KAP 411128 / KJS 420**).
   - **Wajib Pajak Badan (`UMKM_BADAN` — CV/PT/Koperasi)**: Tarif `0,5%` langsung dari omzet bruto bulanan sejak Rupiah pertama.
   - Peringatan otomatis apabila omzet tahunan mendekati atau melewati batas wajib pengukuhan PKP (**Rp. 4,800,000,000**).
2. **PPN Pedagang Eceran PKP — PMK Nomor 131 Tahun 2024**:
   - Menggunakan formula **DPP Nilai Lain `11/12`** dikalikan tarif PPN `12%` (tarif efektif `11%` untuk barang non-mewah), mendukung pengkreditan Faktur PPN Masukan supplier serta ekspor CSV Faktur Digunggung Coretax (**KAP 411211 / KJS 100**).

---

## 6. Pengujian Otomatis & Build Produksi

### Menjalankan Seluruh Suite Pengujian
```bash
# Backend Rust: 24 pengujian (RBAC, Argon2id, Costing multi-dimensi, Pajak PP 55/PMK 131, SHA-256 Chain, SQLite Triggers, Sync)
cargo test --workspace

# Frontend Web: Vitest (CurrencyInput Rp. 1,000,000, Navigation Stack, Item Code Lookup, Tax Engine, Wholesale Tiers)
pnpm test:web
```

### Build Produksi Lintas Platform
```bash
# 1. Web / PWA Static Bundle (output: apps/web/dist)
pnpm build:web

# 2. Desktop Windows (.msi / .exe) atau macOS (.dmg) via Tauri v2
pnpm build:desktop

# 3. Android APK / AAB via Tauri v2 Mobile
pnpm build:android
```
