import { FileText, Info, Printer, QrCode, Sparkles, Truck, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { PageHeader } from '../../components/PageHeader';
import { printThermalText } from '../../services/hardware/printer';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Customer, ShippingLabel } from '../../types/pos';

const COURIERS = [
  'Ekspedisi Lintas Abadi',
  'JNE Express',
  'J&T Express',
  'SiCepat',
  'Anteraja',
  'POS Indonesia',
  'Kurir Toko Sendiri',
];

export function ShippingPage() {
  const { dashboard, printerName, showToast } = usePosStore();
  const [courier, setCourier] = useState(COURIERS[0]);
  const [awb, setAwb] = useState('');
  const [recipient, setRecipient] = useState('');
  const [notes, setNotes] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [history, setHistory] = useState<ShippingLabel[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);

  useEffect(() => {
    void Promise.all([posApi.listShippingLabels(), posApi.listCustomers()]).then(([labels, custs]) => {
      setHistory(labels);
      setCustomers(custs);
    });
  }, []);

  const buildLabelText = (label: Pick<ShippingLabel, 'courier_name' | 'awb_number' | 'recipient_name' | 'notes'>) =>
    [
      '================================',
      `PENGIRIM : ${dashboard?.store.name ?? 'ARISCA PLASTIK'}`,
      `TELP     : ${dashboard?.store.phone ?? '-'}`,
      `EKSPEDISI: ${label.courier_name}`,
      `NO RESI  : ${label.awb_number}`,
      '--------------------------------',
      `PENERIMA : ${label.recipient_name}`,
      ...(label.notes ? [`CATATAN  : ${label.notes}`] : []),
      '================================',
    ].join('\n');

  const handlePrintLabel = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { label } = await posApi.createShippingLabel({
        courier_name: courier,
        awb_number: awb,
        recipient_name: recipient,
        notes,
      });
      await printThermalText(buildLabelText(label), printerName);
      setHistory((prev) => [label, ...prev]);
      showToast(`Label resi ${label.awb_number} dicetak!`);
      setAwb('');
      setRecipient('');
      setNotes('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mencetak resi', 'error');
    }
  };

  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <PageHeader title="Cetak Resi" />

      <form onSubmit={handlePrintLabel} className="mx-auto w-full max-w-3xl space-y-4 p-4">
        <div className="flex items-center gap-2.5 text-xs italic text-gray-500">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#E6F4EF] text-[#134E3E]">
            <Info className="h-4 w-4" />
          </span>
          <p>Pilih pelanggan untuk isi cepat, atau ketik manual sebelum mencetak label resi.</p>
        </div>

        <div className="kasmini-card space-y-4 p-5">
          {/* Quick Autofill from Existing Customer */}
          {customers.length > 0 && (
            <div>
              <label htmlFor="ship-cust-fill" className="mb-1.5 block text-xs font-bold text-[#134E3E]">
                Isi Cepat dari Daftar Pelanggan (Opsional)
              </label>
              <select
                id="ship-cust-fill"
                defaultValue=""
                onChange={(e) => {
                  const found = customers.find((c) => c.id === e.target.value);
                  if (found) {
                    setRecipient(found.phone ? `${found.name} (${found.phone})` : found.name);
                    if (found.address) setNotes(`Alamat: ${found.address}`);
                  }
                }}
                className="kasmini-input text-xs font-semibold"
              >
                <option value="">-- Pilih pelanggan untuk auto-isi --</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    [{c.customer_code}] {c.name} {c.phone ? `— ${c.phone}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="ship-courier" className="mb-1.5 block text-xs font-bold text-gray-700">
              Ekspedisi Pengiriman
            </label>
            <div className="relative">
              <Truck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#134E3E]" />
              <select
                id="ship-courier"
                value={courier}
                onChange={(e) => setCourier(e.target.value)}
                className="kasmini-input pl-10 font-semibold"
              >
                {COURIERS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="ship-awb" className="mb-1.5 block text-xs font-bold text-gray-700">
              Nomor Resi / AWB
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="ship-awb"
                  required
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={awb}
                  onChange={(e) => setAwb(e.target.value)}
                  placeholder="Masukkan nomor resi"
                  className="kasmini-input pr-24 font-mono"
                />
                <button
                  type="button"
                  onClick={async () => setAwb(await posApi.generateAwb(courier))}
                  className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-bold text-amber-600 shadow-xs"
                >
                  <Sparkles className="h-3.5 w-3.5" /> Generate
                </button>
              </div>
              <button
                type="button"
                aria-label="Scan barcode resi"
                onClick={() => setScannerOpen(true)}
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#134E3E] text-white"
              >
                <QrCode className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="ship-recipient" className="mb-1.5 block text-xs font-bold text-gray-700">
              Nama Penerima
            </label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
              <input
                id="ship-recipient"
                required
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="Nama pembeli"
                className="kasmini-input pl-10"
              />
            </div>
          </div>

          <div>
            <label htmlFor="ship-notes" className="mb-1.5 block text-xs font-bold text-gray-700">
              Alamat / Keterangan Tambahan
            </label>
            <div className="relative">
              <FileText className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-gray-500" />
              <textarea
                id="ship-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Contoh: Jl. Ahmad Yani No. 12 — Pecah Belah, Jangan Dibanting"
                className="kasmini-input pl-10"
              />
            </div>
          </div>
        </div>

        {history.length > 0 && (
          <div className="space-y-2">
            <h2 className="text-xs font-bold uppercase text-gray-500">Riwayat Label Tercetak ({history.length})</h2>
            {history.slice(0, 10).map((h) => (
              <div key={h.id} className="kasmini-card flex items-center justify-between gap-2 px-4 py-3 text-xs">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono font-extrabold text-[#134E3E]">{h.awb_number}</p>
                  <p className="truncate text-gray-600">
                    {h.courier_name} • {h.recipient_name}
                  </p>
                  <p className="text-[10px] tabular-nums text-gray-400">{h.created_at.slice(0, 10)}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await printThermalText(buildLabelText(h), printerName);
                    showToast(`Cetak ulang resi ${h.awb_number}`);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#E6F4EF] px-3 py-1.5 text-[11px] font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white"
                >
                  <Printer className="h-3.5 w-3.5" /> Cetak Ulang
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-md md:bottom-0 md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
          <div className="mx-auto max-w-md">
            <button
              type="submit"
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg"
            >
              <Printer className="h-4 w-4" /> Cetak Label Resi
            </button>
          </div>
        </div>
      </form>

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => setAwb(code)}
        title="Scan Barcode Resi / AWB"
      />
    </div>
  );
}
