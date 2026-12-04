import { Camera, QrCode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { playScanBeep, triggerHaptic } from '../services/hardware/haptics';
import { scanBarcodeNativeOrWeb } from '../services/hardware/scanner';
import { ModalDialog } from './ModalDialog';

interface BarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  title?: string;
}

export function BarcodeScannerModal({
  open,
  onClose,
  onDetected,
  title = 'Scan Barcode / QR Code',
}: BarcodeScannerModalProps) {
  const [manualCode, setManualCode] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanningWeb, setScanningWeb] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let controls: { stop: () => void } | null = null;

    const start = async () => {
      setCameraError(null);
      try {
        // 1. Try Tauri Mobile ML Kit / CameraX native scanner first
        const nativeRes = await scanBarcodeNativeOrWeb();
        if (nativeRes && active) {
          triggerHaptic('scan');
          playScanBeep();
          onDetected(nativeRes.content);
          onClose();
          return;
        }
      } catch (err) {
        if (active) setCameraError(err instanceof Error ? err.message : 'Gagal akses kamera');
        return;
      }

      // 2. Web / Desktop fallback via @zxing/browser camera stream
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.mediaDevices?.getUserMedia === 'function' &&
        videoRef.current
      ) {
        try {
          setScanningWeb(true);
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          const reader = new BrowserMultiFormatReader();
          controls = await reader.decodeFromVideoDevice(undefined, videoRef.current, (res) => {
            if (res && active) {
              controls?.stop();
              triggerHaptic('scan');
              playScanBeep();
              onDetected(res.getText());
              onClose();
            }
          });
        } catch {
          if (active) {
            setScanningWeb(false);
            setCameraError('Kamera tidak terdeteksi — gunakan alat scan barcode USB atau ketik kode di bawah.');
          }
        }
      } else {
        setCameraError('Kamera browser tidak tersedia — gunakan alat scan barcode USB atau ketik kode di bawah.');
      }
    };

    void start();
    return () => {
      active = false;
      controls?.stop();
      setScanningWeb(false);
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        void import('@tauri-apps/plugin-barcode-scanner')
          .then((s) => s.cancel())
          .catch(() => {});
      }
    };
  }, [open, onClose, onDetected]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    onDetected(manualCode.trim());
    setManualCode('');
    onClose();
  };

  return (
    <ModalDialog open={open} onClose={onClose} title={title}>
      <div className="space-y-4">
        <div className="relative overflow-hidden rounded-xl bg-[#0E3B2F] aspect-video flex items-center justify-center text-white">
          <video
            ref={videoRef}
            className={`h-full w-full object-cover ${scanningWeb ? 'block' : 'hidden'}`}
            muted
            playsInline
          />
          {!scanningWeb && (
            <div className="flex flex-col items-center gap-2 p-6 text-center">
              <Camera className="h-10 w-10 text-[#5CC98D]" />
              <p className="text-sm text-white/90">
                {cameraError ?? 'Menyiapkan kamera scanner...'}
              </p>
            </div>
          )}
          <div className="pointer-events-none absolute inset-6 rounded-xl border-2 border-[#5CC98D]/80" />
        </div>

        <form onSubmit={handleManualSubmit} className="space-y-3">
          <div>
            <label htmlFor="manual-barcode-input" className="mb-1.5 block text-xs font-semibold text-gray-600">
              Input Manual / Simulasi Barcode (Contoh: 2000000010080)
            </label>
            <div className="flex gap-2">
              <input
                id="manual-barcode-input"
                type="text"
                inputMode="numeric"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Scan atau ketik kode barcode..."
                className="kasmini-input flex-1"
                autoFocus
              />
              <button
                type="submit"
                className="flex items-center gap-1.5 rounded-xl bg-[#134E3E] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0E3B2F]"
              >
                <QrCode className="h-4 w-4" />
                Gunakan
              </button>
            </div>
          </div>
        </form>
      </div>
    </ModalDialog>
  );
}
