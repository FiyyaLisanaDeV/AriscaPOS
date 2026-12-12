import type {
  Expense,
  MonthlyTaxRow,
  PublicUser,
  TaxInputVat,
  TaxMonthlyPayment,
  TaxProfile,
  TaxScheme,
  Transaction,
} from '../../types/pos';
import { logCenter } from '../diagnostics/logCenter';
import { csvCell, downloadTextFile, escapeHtml, formatRp, isoToLocalDate } from '../../utils/format';
import { printHtmlDocument } from '../hardware/printer';
import { isTauriRuntime } from '../hardware/scanner';
import { enterpriseApi } from '../enterprise/enterpriseApi';

const TAX_STORAGE_KEY = 'kasmini_tax_assistant_v1';

export const UMKM_OP_EXEMPT_THRESHOLD_RP = 500_000_000;
export const PKP_TURNOVER_THRESHOLD_RP = 4_800_000_000;
export const UMKM_PPH_FINAL_RATE = 0.005;

export const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

interface TaxLocalStore {
  profile: TaxProfile;
  payments: TaxMonthlyPayment[];
  input_vats: TaxInputVat[];
}

function defaultTaxStore(): TaxLocalStore {
  return {
    profile: {
      store_id: '01JPOSSTOREARISCAPLASTIK01',
      tax_scheme: 'UMKM_OP',
      npwp: '',
      nitku: '',
      taxpayer_name: 'ARISCA PLASTIK',
      is_pkp: false,
      umkm_start_year: 2024,
      use_pmk131_dpp: true,
      updated_at: new Date().toISOString(),
    },
    payments: [],
    input_vats: [],
  };
}

function uid(prefix: string): string {
  return `${prefix}${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

export function computePmk131Vat(dpp: number, usePmk131 = true): {
  dpp_nilai_lain: number;
  vat_amount: number;
  coretax_code: string;
  effective_rate_label: string;
} {
  const safeDpp = Math.max(0, Math.round(dpp));
  if (!usePmk131) {
    return {
      dpp_nilai_lain: safeDpp,
      vat_amount: Math.round((safeDpp * 12) / 100),
      coretax_code: '01',
      effective_rate_label: '12% (Barang Mewah / Tarif Penuh)',
    };
  }
  const dppLain = Math.round((safeDpp * 11) / 12);
  const vat = Math.round((dppLain * 12) / 100);
  return {
    dpp_nilai_lain: dppLain,
    vat_amount: vat,
    coretax_code: '04',
    effective_rate_label: '12% × DPP Nilai Lain 11/12 (Efektif 11% — PMK 131/2024)',
  };
}

export function computeTaxWorksheet(
  year: number,
  profile: TaxProfile,
  transactions: Transaction[],
  payments: TaxMonthlyPayment[],
  inputVats: TaxInputVat[],
): {
  rows: MonthlyTaxRow[];
  annual_gross_turnover: number;
  annual_exempt_turnover: number;
  annual_taxable_turnover: number;
  annual_pph_final_due: number;
  annual_pph_final_paid: number;
  annual_vat_output: number;
  annual_vat_input: number;
  annual_vat_net: number;
  exempt_progress_pct: number;
  pkp_progress_pct: number;
  umkm_remaining_years: number | null;
} {
  const monthlyTurnover = new Array<number>(12).fill(0);
  const monthlyTxCount = new Array<number>(12).fill(0);
  const monthlyCollectedVat = new Array<number>(12).fill(0);
  const monthlyInputVat = new Array<number>(12).fill(0);

  for (const tx of transactions) {
    if (tx.status === 'CANCELLED') continue;
    const localDate = isoToLocalDate(tx.transacted_at);
    const txYear = Number(localDate.slice(0, 4));
    const txMonth = Number(localDate.slice(5, 7));
    if (txYear !== year || txMonth < 1 || txMonth > 12) continue;
    const idx = txMonth - 1;
    // Peredaran bruto (omzet) = total penjualan bersih di luar PPN yang dipungut
    const grossExVat = Math.max(0, tx.total_amount - (tx.tax_amount ?? 0));
    monthlyTurnover[idx] += grossExVat;
    monthlyTxCount[idx] += 1;
    monthlyCollectedVat[idx] += tx.tax_amount ?? 0;
  }

  for (const iv of inputVats) {
    if (!iv.is_creditable) continue;
    const ivYear = Number(iv.invoice_date.slice(0, 4));
    const ivMonth = Number(iv.invoice_date.slice(5, 7));
    if (ivYear !== year || ivMonth < 1 || ivMonth > 12) continue;
    monthlyInputVat[ivMonth - 1] += Math.max(0, iv.vat_amount);
  }

  let cumulative = 0;
  let annualExempt = 0;
  let annualTaxable = 0;
  let annualPphDue = 0;
  let annualPphPaid = 0;
  let annualVatOut = 0;
  let annualVatIn = 0;

  const rows: MonthlyTaxRow[] = [];

  for (let i = 0; i < 12; i++) {
    const month = i + 1;
    const gross = monthlyTurnover[i];
    const prevCum = cumulative;
    cumulative += gross;

    let exemptPart = 0;
    let taxablePart = 0;
    let pphDue = 0;

    if (profile.tax_scheme === 'UMKM_OP') {
      const rem = Math.max(0, UMKM_OP_EXEMPT_THRESHOLD_RP - prevCum);
      exemptPart = Math.min(gross, rem);
      taxablePart = gross - exemptPart;
      pphDue = Math.round(taxablePart * UMKM_PPH_FINAL_RATE);
    } else if (profile.tax_scheme === 'UMKM_BADAN') {
      exemptPart = 0;
      taxablePart = gross;
      pphDue = Math.round(gross * UMKM_PPH_FINAL_RATE);
    }

    const vatCalc = computePmk131Vat(gross, profile.use_pmk131_dpp);
    // If PKP mode is enabled, use actual collected VAT if transactions had tax_amount, otherwise computed PMK 131 VAT
    const vatOutput =
      profile.is_pkp || profile.tax_scheme === 'PKP_UMUM'
        ? monthlyCollectedVat[i] > 0
          ? monthlyCollectedVat[i]
          : vatCalc.vat_amount
        : 0;
    const vatInput = monthlyInputVat[i];
    const vatNet = vatOutput - vatInput;

    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const duePph = `${nextYear}-${String(nextMonth).padStart(2, '0')}-15`;
    const lastDayNextMonth = new Date(nextYear, nextMonth, 0).getDate();
    const duePpn = `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(lastDayNextMonth).padStart(2, '0')}`;

    const payment =
      payments.find(
        (p) =>
          p.fiscal_year === year &&
          p.fiscal_month === month &&
          p.tax_kind === (profile.tax_scheme === 'PKP_UMUM' ? 'PPN_MASA' : 'PPH_FINAL_UMKM'),
      ) ?? null;

    annualExempt += exemptPart;
    annualTaxable += taxablePart;
    annualPphDue += pphDue;
    if (payment?.status === 'PAID' && payment.tax_kind === 'PPH_FINAL_UMKM') annualPphPaid += payment.paid_amount;
    annualVatOut += vatOutput;
    annualVatIn += vatInput;

    rows.push({
      month,
      month_label: MONTH_NAMES_ID[i],
      tx_count: monthlyTxCount[i],
      gross_turnover: gross,
      cumulative_turnover: cumulative,
      exempt_portion: exemptPart,
      taxable_turnover: taxablePart,
      pph_final_due: pphDue,
      vat_dpp_nilai_lain: vatCalc.dpp_nilai_lain,
      vat_output: vatOutput,
      vat_input: vatInput,
      vat_net_payable: vatNet,
      due_date_pph: duePph,
      due_date_ppn: duePpn,
      payment,
    });
  }

  const maxYears = profile.tax_scheme === 'UMKM_OP' ? 7 : profile.tax_scheme === 'UMKM_BADAN' ? 4 : null;
  const remainingYears =
    maxYears !== null ? Math.max(0, profile.umkm_start_year + maxYears - 1 - year) : null;

  return {
    rows,
    annual_gross_turnover: cumulative,
    annual_exempt_turnover: annualExempt,
    annual_taxable_turnover: annualTaxable,
    annual_pph_final_due: annualPphDue,
    annual_pph_final_paid: annualPphPaid,
    annual_vat_output: annualVatOut,
    annual_vat_input: annualVatIn,
    annual_vat_net: annualVatOut - annualVatIn,
    exempt_progress_pct: Math.min(100, Math.round((cumulative / UMKM_OP_EXEMPT_THRESHOLD_RP) * 1000) / 10),
    pkp_progress_pct: Math.min(100, Math.round((cumulative / PKP_TURNOVER_THRESHOLD_RP) * 1000) / 10),
    umkm_remaining_years: remainingYears,
  };
}

export function exportPp55AnnualCsv(year: number, profile: TaxProfile, rows: MonthlyTaxRow[]): string {
  const header = [
    'Tahun Pajak',
    'Masa Pajak',
    'NPWP/NIK',
    'Nama Wajib Pajak',
    'Skema Pajak',
    'Jumlah Nota',
    'Peredaran Bruto / Omzet (Rp)',
    'Akumulasi Omzet YTD (Rp)',
    'Omzet Bebas Pajak OP <=500Jt (Rp)',
    'DPP PPh Final 0.5% (Rp)',
    'PPh Final Terutang (Rp)',
    'Kode KAP-KJS',
    'Jatuh Tempo Setor',
    'Status Setor',
    'NTPN / Kode Billing',
  ].join(',');

  const lines = rows.map((r) =>
    [
      year,
      csvCell(r.month_label),
      csvCell(profile.npwp || '-'),
      csvCell(profile.taxpayer_name),
      csvCell(profile.tax_scheme),
      r.tx_count,
      r.gross_turnover,
      r.cumulative_turnover,
      r.exempt_portion,
      r.taxable_turnover,
      r.pph_final_due,
      csvCell('411128-420'),
      csvCell(r.due_date_pph),
      csvCell(r.pph_final_due === 0 ? 'NIHIL/BEBAS' : r.payment?.status ?? 'BELUM_SETOR'),
      csvCell(r.payment?.ntpn || r.payment?.billing_code || '-'),
    ].join(','),
  );

  const filename = `lampiran-spt-pp55-${year}-${(profile.taxpayer_name || 'toko').toLowerCase().replace(/\s+/g, '-')}.csv`;
  downloadTextFile(filename, [header, ...lines].join('\n'));
  return filename;
}

export function exportVatCoretaxCsv(year: number, profile: TaxProfile, rows: MonthlyTaxRow[], inputVats: TaxInputVat[]): string {
  const header = [
    'Tahun',
    'Masa Pajak',
    'Kode Transaksi Coretax',
    'Kategori Faktur',
    'Harga Jual / Omzet (Rp)',
    'DPP Nilai Lain 11/12 (Rp)',
    'PPN Keluaran 12%xDPP Lain (Rp)',
    'PPN Masukan Dikreditkan (Rp)',
    'PPN Kurang/(Lebih) Bayar (Rp)',
    'Kode KAP-KJS',
    'Jatuh Tempo',
  ].join(',');

  const lines = rows.map((r) =>
    [
      year,
      `"${r.month_label}"`,
      profile.use_pmk131_dpp ? '"04"' : '"01"',
      '"Pedagang Eceran (Digunggung)"',
      r.gross_turnover,
      r.vat_dpp_nilai_lain,
      r.vat_output,
      r.vat_input,
      r.vat_net_payable,
      '"411211-100"',
      r.due_date_ppn,
    ].join(','),
  );

  const inputSection =
    inputVats.length > 0
      ? [
          '',
          'DAFTAR FAKTUR PAJAK MASUKAN (SUPPLIER)',
          'No Faktur,Tanggal,Supplier,NPWP Supplier,DPP (Rp),PPN Masukan (Rp),Dapat Dikreditkan,Catatan',
          ...inputVats
            .filter((v) => Number(v.invoice_date.slice(0, 4)) === year)
            .map((v) =>
              [
                csvCell(v.invoice_no),
                csvCell(v.invoice_date),
                csvCell(v.supplier_name),
                csvCell(v.supplier_npwp),
                v.dpp_amount,
                v.vat_amount,
                v.is_creditable ? 'YA' : 'TIDAK',
                csvCell(v.notes),
              ].join(','),
            ),
        ]
      : [];

  const filename = `rekap-ppn-coretax-${year}.csv`;
  downloadTextFile(filename, [header, ...lines, ...inputSection].join('\n'));
  return filename;
}

export function printTaxWorksheetHtml(
  year: number,
  profile: TaxProfile,
  rows: MonthlyTaxRow[],
  totals: {
    annual_gross_turnover: number;
    annual_exempt_turnover: number;
    annual_taxable_turnover: number;
    annual_pph_final_due: number;
    annual_pph_final_paid: number;
    annual_vat_output: number;
    annual_vat_input: number;
    annual_vat_net: number;
  },
  expenses: Expense[],
) {
  const deductibleExp = expenses
    .filter((e) => Number(e.expense_date.slice(0, 4)) === year && e.is_tax_deductible !== false)
    .reduce((s, e) => s + e.amount, 0);

  const trs = rows
    .map(
      (r) => `
      <tr>
        <td>${r.month_label} ${year}</td>
        <td style="text-align:right">${r.tx_count}</td>
        <td style="text-align:right">${formatRp(r.gross_turnover)}</td>
        <td style="text-align:right">${formatRp(r.cumulative_turnover)}</td>
        <td style="text-align:right">${formatRp(r.exempt_portion)}</td>
        <td style="text-align:right">${formatRp(r.taxable_turnover)}</td>
        <td style="text-align:right;font-weight:700">${formatRp(r.pph_final_due)}</td>
        <td>${escapeHtml(r.pph_final_due === 0 ? 'Bebas / Nihil' : r.payment?.status === 'PAID' ? `Lunas (${r.payment.ntpn || 'NTPN'})` : `Belum Setor (JT ${r.due_date_pph})`)}</td>
      </tr>`,
    )
    .join('');

  const html = `<!doctype html>
  <html lang="id">
  <head>
    <meta charset="utf-8" />
    <title>Kertas Kerja Pelaporan Pajak ${year} — ${escapeHtml(profile.taxpayer_name)}</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; padding: 24px; font-size: 12px; }
      h1 { font-size: 18px; margin: 0 0 4px; color: #134E3E; }
      .meta { margin-bottom: 16px; border: 1px solid #d1d5db; border-radius: 8px; padding: 12px; display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
      table { width: 100%; border-collapse: collapse; margin-top: 12px; }
      th, td { border: 1px solid #d1d5db; padding: 6px 8px; }
      th { background: #134E3E; color: #fff; font-size: 11px; text-align: left; }
      tfoot td { background: #E6F4EF; font-weight: 800; }
      .note { margin-top: 16px; font-size: 11px; color: #4b5563; }
    </style>
  </head>
  <body>
    <h1>REKAPITULASI PEREDARAN BRUTO &amp; PAJAK TOKO — TAHUN PAJAK ${year}</h1>
    <p style="margin:0 0 12px;color:#4b5563">Lampiran Bantu Pelaporan SPT Tahunan &amp; Coretax DJP (PP 55/2022 &amp; PMK 131/2024)</p>
    <div class="meta">
      <div><strong>Nama Wajib Pajak / Toko:</strong> ${escapeHtml(profile.taxpayer_name)}</div>
      <div><strong>NPWP / NIK (16 Digit):</strong> ${escapeHtml(profile.npwp || '-')}</div>
      <div><strong>Skema Pajak:</strong> ${escapeHtml(profile.tax_scheme)} ${profile.is_pkp ? '(PKP)' : '(Non-PKP)'}</div>
      <div><strong>NITKU / Tahun Mulai UMKM:</strong> ${escapeHtml(profile.nitku || '-')} / ${profile.umkm_start_year}</div>
      <div><strong>Kode Akun Pajak (PPh Final UMKM):</strong> 411128 — KJS 420</div>
      <div><strong>Total Biaya Operasional Fiskal (${year}):</strong> ${formatRp(deductibleExp)}</div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Masa Pajak</th>
          <th style="text-align:right">Nota</th>
          <th style="text-align:right">Omzet Bruto</th>
          <th style="text-align:right">Akumulasi YTD</th>
          <th style="text-align:right">Bebas OP ≤500Jt</th>
          <th style="text-align:right">DPP PPh 0,5%</th>
          <th style="text-align:right">PPh Final Terutang</th>
          <th>Status Setor / NTPN</th>
        </tr>
      </thead>
      <tbody>${trs}</tbody>
      <tfoot>
        <tr>
          <td colspan="2">TOTAL ${year}</td>
          <td style="text-align:right">${formatRp(totals.annual_gross_turnover)}</td>
          <td style="text-align:right">${formatRp(totals.annual_gross_turnover)}</td>
          <td style="text-align:right">${formatRp(totals.annual_exempt_turnover)}</td>
          <td style="text-align:right">${formatRp(totals.annual_taxable_turnover)}</td>
          <td style="text-align:right">${formatRp(totals.annual_pph_final_due)}</td>
          <td>Sudah Disetor: ${formatRp(totals.annual_pph_final_paid)}</td>
        </tr>
      </tfoot>
    </table>
    ${
      profile.is_pkp || profile.tax_scheme === 'PKP_UMUM'
        ? `<p class="note"><strong>Ringkasan PPN (${year}):</strong> PPN Keluaran ${formatRp(totals.annual_vat_output)} − PPN Masukan ${formatRp(totals.annual_vat_input)} = <strong>PPN Kurang/(Lebih) Bayar ${formatRp(totals.annual_vat_net)}</strong> (KAP 411211 / KJS 100).</p>`
        : ''
    }
    <p class="note">Dicetak otomatis dari Arisca POS v2.5.0 pada ${new Date().toLocaleString('id-ID')}. Harap verifikasi ulang sebelum unggah ke Coretax DJP.</p>
    <script>window.onload = () => { window.print(); }</script>
  </body>
  </html>`;

  printHtmlDocument(`Kertas Kerja SPT ${year} - ${profile.taxpayer_name}`, html);
}

class TaxAssistantClient {
  private hydrated = false;

  async hydrateFromSqlite(): Promise<void> {
    if (!isTauriRuntime() || this.hydrated) return;
    try {
      const snap = await logCenter.tracedInvoke<TaxLocalStore>(
        'get_tax_snapshot',
        undefined,
        { layer: 'IPC_TAX', fallbackOnError: true },
      );
      if (snap && snap.profile) {
        this.save(snap);
        this.hydrated = true;
      }
    } catch {
      // Ignore if unauthenticated
    }
  }

  resetHydration(): void {
    this.hydrated = false;
  }

  private load(): TaxLocalStore {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TAX_STORAGE_KEY) : null;
      if (raw) return JSON.parse(raw) as TaxLocalStore;
    } catch {
      // ignore
    }
    const seeded = defaultTaxStore();
    this.save(seeded);
    return seeded;
  }

  private save(st: TaxLocalStore) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(TAX_STORAGE_KEY, JSON.stringify(st));
      }
    } catch {
      // ignore
    }
  }

  getProfile(): TaxProfile {
    return this.load().profile;
  }

  async saveProfile(owner: PublicUser, patch: Partial<TaxProfile>): Promise<TaxProfile> {
    const st = this.load();
    const old = { ...st.profile };
    st.profile = {
      ...st.profile,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    if (isTauriRuntime()) {
      await logCenter.tracedInvoke(
        'upsert_tax_profile',
        { profile: st.profile },
        { layer: 'IPC_TAX' },
      );
    }
    this.save(st);
    await enterpriseApi.appendAudit(owner, 'OWNER', 'TAX_PROFILE_UPDATED', 'TAX_PROFILE', st.profile.store_id, st.profile.tax_scheme, old, st.profile);
    return st.profile;
  }

  listPayments(): TaxMonthlyPayment[] {
    return this.load().payments;
  }

  async upsertMonthlyPayment(
    owner: PublicUser,
    input: Omit<TaxMonthlyPayment, 'id'> & { id?: string },
  ): Promise<TaxMonthlyPayment> {
    const st = this.load();
    const existingIdx = st.payments.findIndex(
      (p) =>
        p.fiscal_year === input.fiscal_year &&
        p.fiscal_month === input.fiscal_month &&
        p.tax_kind === input.tax_kind,
    );
    const rec: TaxMonthlyPayment = {
      ...input,
      id: input.id || (existingIdx >= 0 ? st.payments[existingIdx].id : uid('01JTXP')),
    };
    if (isTauriRuntime()) {
      await logCenter.tracedInvoke(
        'upsert_tax_payment',
        {
          payment: { ...rec, store_id: owner.store_id, updated_at: new Date().toISOString() },
        },
        { layer: 'IPC_TAX' },
      );
    }
    if (existingIdx >= 0) st.payments[existingIdx] = rec;
    else st.payments.push(rec);
    this.save(st);
    await enterpriseApi.appendAudit(
      owner,
      'OWNER',
      'TAX_PAYMENT_RECORDED',
      'TAX_PAYMENT',
      rec.id,
      `${rec.fiscal_year}-${String(rec.fiscal_month).padStart(2, '0')}`,
      null,
      { tax_kind: rec.tax_kind, status: rec.status, paid_amount: rec.paid_amount, ntpn: rec.ntpn },
    );
    return rec;
  }

  listInputVats(): TaxInputVat[] {
    return this.load().input_vats;
  }

  async addInputVat(owner: PublicUser, input: Omit<TaxInputVat, 'id'>): Promise<TaxInputVat> {
    const st = this.load();
    const rec: TaxInputVat = { ...input, id: uid('01JVIN') };
    if (isTauriRuntime()) {
      await logCenter.tracedInvoke(
        'add_tax_input_vat',
        {
          input: { ...rec, store_id: owner.store_id, created_at: new Date().toISOString() },
        },
        { layer: 'IPC_TAX' },
      );
    }
    st.input_vats.unshift(rec);
    this.save(st);
    await enterpriseApi.appendAudit(owner, 'OWNER', 'TAX_INPUT_VAT_ADDED', 'TAX_INPUT_VAT', rec.id, rec.invoice_no, null, rec);
    return rec;
  }

  async deleteInputVat(owner: PublicUser, id: string): Promise<void> {
    const st = this.load();
    if (isTauriRuntime()) {
      await logCenter.tracedInvoke('delete_tax_input_vat', { id }, { layer: 'IPC_TAX' });
    }
    st.input_vats = st.input_vats.filter((v) => v.id !== id);
    this.save(st);
    await enterpriseApi.appendAudit(owner, 'OWNER', 'TAX_INPUT_VAT_DELETED', 'TAX_INPUT_VAT', id, null, null, null);
  }
}

export const taxApi = new TaxAssistantClient();
