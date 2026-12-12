import type { Store, Transaction } from '../../types/pos';
import { logCenter } from '../diagnostics/logCenter';
import {
  buildReceiptPrintHtml,
  buildWhatsAppReceiptCaption,
  renderReceiptToPng,
} from './receiptRenderer';
import { isTauriRuntime } from './scanner';

export interface ThermalPrinterDevice {
  name: string;
  interface_type: 'bluetooth' | 'usb' | 'network' | 'browser';
  identifier?: string;
}

interface AriscaNativeBridge {
  shareWhatsApp?: (title: string, text: string) => string;
  shareWhatsAppImage?: (title: string, caption: string, base64Png: string, filename: string) => string;
  shareText?: (title: string, text: string) => string;
  copyText?: (text: string) => boolean;
  printReceipt?: (title: string, receiptText: string, paperWidthMm: number) => boolean;
  printCurrentPage?: (title: string) => boolean;
  printHtml?: (title: string, html: string) => boolean;
  saveAndShareFile?: (filename: string, content: string, mime: string) => string;
  saveAndShareBinaryFile?: (filename: string, base64Data: string, mime: string) => string;
  requestBluetoothPermissions?: () => string;
}

export function getAndroidNativeBridge(): AriscaNativeBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AriscaNative?: AriscaNativeBridge }).AriscaNative;
  return bridge ?? null;
}

export function printCurrentPage(title = 'Laporan Arisca POS'): 'android-print' | 'browser' {
  const native = getAndroidNativeBridge();
  if (native && typeof native.printCurrentPage === 'function') {
    const printCurrentPageNative = native.printCurrentPage;
    if (
      logCenter.traceNativeBridge('printCurrentPage', { title }, () =>
        printCurrentPageNative.call(native, title),
      )
    ) {
      return 'android-print';
    }
  }
  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
  }
  return 'browser';
}

export function printHtmlDocument(title: string, html: string): 'android-print' | 'browser' {
  const native = getAndroidNativeBridge();
  if (native && typeof native.printHtml === 'function') {
    const printHtmlNative = native.printHtml;
    if (
      logCenter.traceNativeBridge('printHtml', { title }, () =>
        printHtmlNative.call(native, title, html),
      )
    ) {
      return 'android-print';
    }
  }
  if (typeof window !== 'undefined') {
    const w = window.open('', '_blank', 'width=980,height=720');
    if (w) {
      w.document.open();
      w.document.write(html);
      w.document.close();
    }
  }
  return 'browser';
}

export async function listThermalPrinters(): Promise<ThermalPrinterDevice[]> {
  if (isTauriRuntime()) {
    try {
      const printers = await logCenter.tracedInvoke<
        Array<{ name: string; interface_type?: string; identifier?: string }>
      >('plugin:thermal-printer|list_thermal_printers', undefined, {
        layer: 'HARDWARE',
        fallbackOnError: true,
      });
      if (Array.isArray(printers) && printers.length > 0) {
        return printers.map((p) => {
          const iface = (p.interface_type ?? 'bluetooth').toLowerCase();
          const normalized: ThermalPrinterDevice['interface_type'] =
            iface.includes('usb')
              ? 'usb'
              : iface.includes('net') || iface.includes('tcp') || iface.includes('wifi')
                ? 'network'
                : 'bluetooth';
          return {
            name: p.name,
            interface_type: normalized,
            identifier: p.identifier,
          };
        });
      }
    } catch {
      // Fallback to OS / Android Print Dialog
    }
  }
  return [{ name: 'Browser / OS Print Dialog (58mm / 80mm)', interface_type: 'browser' }];
}

export async function printThermalText(
  receiptText: string,
  printerName?: string,
  paperWidth: 58 | 80 = 58,
  jobTitle = 'Struk Arisca POS',
  htmlFallback?: string,
): Promise<{ mode: 'thermal' | 'android-print' | 'browser' }> {
  if (isTauriRuntime() && printerName && !printerName.startsWith('Browser')) {
    try {
      await logCenter.tracedInvoke(
        'plugin:thermal-printer|print_thermal_printer',
        {
          printJobRequest: {
            printer: printerName,
            sections: [
              { Text: { text: receiptText, styles: null } },
              { Cut: { mode: 'partial', feed: 3 } },
            ],
            options: {
              code_page: 0,
              use_gbk: false,
            },
            paper_size: paperWidth >= 80 ? 'Mm80' : 'Mm58',
          },
        },
        { layer: 'HARDWARE', fallbackOnError: true },
      );
      return { mode: 'thermal' };
    } catch {
      // Fall back to Android PrintManager or Browser print dialog
    }
  }

  // Android WebView: invoke native PrintManager (prefer rich HTML receipt when available)
  const native = getAndroidNativeBridge();
  if (native) {
    if (htmlFallback && typeof native.printHtml === 'function') {
      const printHtmlNative = native.printHtml;
      if (
        logCenter.traceNativeBridge('printHtml', { jobTitle }, () =>
          printHtmlNative.call(native, jobTitle, htmlFallback),
        )
      ) {
        return { mode: 'android-print' };
      }
    }
    if (typeof native.printReceipt === 'function') {
      const printReceiptNative = native.printReceipt;
      const ok = logCenter.traceNativeBridge('printReceipt', { jobTitle, paperWidth }, () =>
        printReceiptNative.call(native, jobTitle, receiptText, paperWidth),
      );
      if (ok) {
        return { mode: 'android-print' };
      }
    }
  }

  // Trigger clean thermal CSS print on Web / Desktop fallback
  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    const existing = document.getElementById('kasmini-thermal-print-node');
    if (existing) existing.remove();
    const pre = document.createElement('pre');
    pre.id = 'kasmini-thermal-print-node';
    pre.className = 'thermal-print-area';
    pre.textContent = receiptText;
    document.body.appendChild(pre);
    window.print();
    setTimeout(() => pre.remove(), 500);
  }
  return { mode: 'browser' };
}

export async function printTransactionReceipt(
  store: Store | undefined,
  tx: Transaction,
  receiptText: string,
  printerName?: string,
  paperWidth: 58 | 80 = 58,
): Promise<{ mode: 'thermal' | 'android-print' | 'browser' }> {
  const html = buildReceiptPrintHtml(store, tx, paperWidth);
  return printThermalText(receiptText, printerName, paperWidth, `Struk ${tx.receipt_no}`, html);
}

/**
 * Shares the redesigned receipt as a high-res PNG image via WhatsApp (or native Share Sheet)
 * with the buyer message body: "Terima kasih telah berbelanja di Toko Plastik Arisca..."
 */
export async function shareReceiptImageWhatsApp(
  store: Store | undefined,
  tx: Transaction,
): Promise<'shared_image' | 'downloaded' | 'shared_text'> {
  const caption = buildWhatsAppReceiptCaption(store, tx);
  const title = `Struk ${tx.receipt_no}`;
  const rendered = await renderReceiptToPng(store, tx);

  // 1. Android Native Bridge: attaches crisp PNG image + WhatsApp caption directly
  const native = getAndroidNativeBridge();
  if (native && typeof native.shareWhatsAppImage === 'function') {
    const shareImgNative = native.shareWhatsAppImage;
    const res = logCenter.traceNativeBridge(
      'shareWhatsAppImage',
      { title, filename: rendered.filename },
      () => shareImgNative.call(native, title, caption, rendered.base64, rendered.filename),
    );
    if (res === 'shared_image') return 'shared_image';
  }

  // 2. Web Share Level 2 (supports sharing File objects on modern mobile browsers / macOS)
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const bin = atob(rendered.base64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      const file = new File([arr], rendered.filename, { type: 'image/png' });
      const canShareFiles =
        typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
      if (canShareFiles) {
        await navigator.share({ title, text: caption, files: [file] });
        return 'shared_image';
      }
    } catch {
      // Fall through to desktop download + caption copy
    }
  }

  // 3. Desktop Web fallback: download PNG image + copy caption text to clipboard
  if (typeof document !== 'undefined') {
    const a = document.createElement('a');
    a.href = rendered.dataUrl;
    a.download = rendered.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(caption);
    } catch {
      // Ignore clipboard rejection
    }
  }
  return 'downloaded';
}

export async function shareReceiptText(
  title: string,
  receiptText: string,
): Promise<'shared' | 'copied'> {
  const native = getAndroidNativeBridge();
  if (native && typeof native.shareWhatsApp === 'function') {
    const res = native.shareWhatsApp(title, receiptText);
    if (res === 'shared') return 'shared';
    if (res === 'copied') return 'copied';
  }

  if (typeof navigator !== 'undefined' && 'share' in navigator) {
    try {
      await navigator.share({ title, text: receiptText });
      return 'shared';
    } catch {
      // User dismissed or unsupported, fall back below
    }
  }

  if (native && typeof native.copyText === 'function') {
    native.copyText(receiptText);
    return 'copied';
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(receiptText);
      return 'copied';
    } catch {
      // Fall through to WhatsApp web URL
    }
  }

  if (typeof window !== 'undefined') {
    const url = `https://wa.me/?text=${encodeURIComponent(receiptText)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    return 'shared';
  }
  return 'copied';
}
