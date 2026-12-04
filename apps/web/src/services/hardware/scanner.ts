import { useEffect, useRef } from 'react';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface ScanResult {
  content: string;
  format: string;
  source: 'tauri-mobile' | 'web-camera' | 'manual';
}

/**
 * Unified cross-platform barcode scanner:
 * - Android/iOS (Tauri v2): Uses official `@tauri-apps/plugin-barcode-scanner` (ML Kit / CameraX)
 * - Web / Desktop: Uses native `BarcodeDetector` / `@zxing/browser` when camera is available
 */
export async function scanBarcodeNativeOrWeb(): Promise<ScanResult | null> {
  if (isTauriRuntime()) {
    try {
      const { platform } = await import('@tauri-apps/plugin-os');
      const currentPlatform = await platform();
      if (currentPlatform === 'android' || currentPlatform === 'ios') {
        const scanner = await import('@tauri-apps/plugin-barcode-scanner');
        let perm = await scanner.checkPermissions();
        if (perm !== 'granted') {
          perm = await scanner.requestPermissions();
        }
        if (perm !== 'granted') {
          throw new Error('Izin kamera ditolak. Aktifkan izin kamera di pengaturan perangkat.');
        }
        const res = await scanner.scan({
          windowed: false,
          formats: [
            scanner.Format.EAN13,
            scanner.Format.EAN8,
            scanner.Format.Code128,
            scanner.Format.QRCode,
          ],
        });
        return {
          content: res.content,
          format: String(res.format),
          source: 'tauri-mobile',
        };
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Izin kamera')) {
        throw err;
      }
      // Fallback to modal camera / manual scanner on desktop
    }
  }
  return null;
}

/**
 * Windows / Desktop USB HID Barcode Scanner hook (Keyboard-Wedge detector).
 * Captures bursts of characters typed faster than 50ms/char ending in `Enter`.
 */
export function useHidBarcodeScanner(
  onScan: (barcode: string) => void,
  enabled = true,
) {
  const bufferRef = useRef('');
  const lastTimeRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');

      const now = performance.now();
      const delta = now - lastTimeRef.current;
      lastTimeRef.current = now;

      if (e.key === 'Enter') {
        if (bufferRef.current.length >= 6 && delta < 120) {
          e.preventDefault();
          const code = bufferRef.current;
          bufferRef.current = '';
          onScan(code);
        } else {
          bufferRef.current = '';
        }
        return;
      }

      if (e.key.length === 1) {
        if (delta > 80) {
          bufferRef.current = isTextInput ? '' : e.key;
        } else {
          bufferRef.current += e.key;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onScan, enabled]);
}
