import type { Store, Transaction } from '../../types/pos';
import { formatDateId, formatRp, formatTimeId, formatTxStatusLabel } from '../../utils/format';

export interface RenderedReceiptImage {
  base64: string;
  dataUrl: string;
  filename: string;
}

const DEFAULT_STORE_GREETING = 'Terima kasih telah berbelanja di Toko Plastik Arisca';

export function buildWhatsAppReceiptCaption(store: Store | undefined, tx: Transaction): string {
  const dateStr = `${formatDateId(tx.transacted_at)}, ${formatTimeId(tx.transacted_at)}`;
  const statusStr = formatTxStatusLabel(tx.status).toUpperCase();
  const lines = [
    `${DEFAULT_STORE_GREETING} 🙏`,
    '',
    `No. Nota : ${tx.receipt_no}`,
    `Tanggal  : ${dateStr}`,
    `Total    : ${formatRp(tx.total_amount)} (${statusStr} • ${tx.primary_payment})`,
  ];
  if (tx.customer_name) {
    lines.splice(2, 0, `Pelanggan: ${tx.customer_name}`);
  }
  const footer = store?.receipt_footer?.trim();
  if (footer && !footer.toLowerCase().includes('terima kasih telah berbelanja di toko plastik arisca')) {
    lines.push('', footer);
  }
  return lines.join('\n');
}

function formatQtyText(qty: number, unit: string): string {
  const cleanQty = Number.isInteger(qty) ? String(qty) : qty.toFixed(2).replace(/\.?0+$/, '');
  return `${cleanQty} ${unit}`;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.trim().split(/\s+/);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = words[0] ?? '';
  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawDashedLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  x2: number,
  y: number,
  color = '#CBD5E1',
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders a crisp, high-resolution PNG receipt image (760px wide) ready to be
 * shared directly via WhatsApp as an image attachment with caption.
 */
export async function renderReceiptToPng(
  store: Store | undefined,
  tx: Transaction,
): Promise<RenderedReceiptImage> {
  const W = 760;
  const PAD_OUTER = 28;
  const CARD_X = PAD_OUTER;
  const CARD_W = W - PAD_OUTER * 2;
  const INNER_X = CARD_X + 34;
  const INNER_W = CARD_W - 68;
  const RIGHT_X = INNER_X + INNER_W;
  const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  const storeName = (store?.name?.trim() || 'TOKO PLASTIK ARISCA').toUpperCase();
  const storeAddress = store?.address?.trim() || '';
  const storePhone = store?.phone?.trim() || '';
  const storeHeader = store?.receipt_header?.trim() || '';
  const storeFooter = store?.receipt_footer?.trim() || DEFAULT_STORE_GREETING;

  // Measure pass using a scratch canvas
  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = W;
  measureCanvas.height = 100;
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) {
    throw new Error('Canvas 2D context tidak tersedia');
  }

  mctx.font = `500 20px ${FONT}`;
  const addressLines = storeAddress ? wrapCanvasText(mctx, storeAddress, INNER_W - 24) : [];
  const headerLines = storeHeader ? wrapCanvasText(mctx, storeHeader, INNER_W - 24) : [];

  mctx.font = `700 24px ${FONT}`;
  const itemLayouts = tx.items.map((item) => {
    const nameLines = wrapCanvasText(mctx, item.product_name, INNER_W - 180);
    const hasDiscount = item.discount_amount > 0;
    const height = nameLines.length * 30 + 34 + (hasDiscount ? 24 : 0) + 14;
    return { item, nameLines, height };
  });

  mctx.font = `600 20px ${FONT}`;
  const footerLines = wrapCanvasText(mctx, storeFooter, INNER_W - 20);

  // Calculate exact height dynamically so long receipts never clip!
  const headerBlockH =
    126 +
    addressLines.length * 26 +
    (storePhone ? 28 : 0) +
    headerLines.length * 26;
  const statusStripH = 74;
  const metaRowsCount = 3 + (tx.customer_name ? 1 : 0);
  const metaBlockH = metaRowsCount * 36 + 24;
  const itemsHeaderH = 44;
  const itemsBlockH = itemLayouts.reduce((sum, x) => sum + x.height, 0) + 12;

  const remainingDue = Math.max(0, tx.total_amount - tx.paid_amount);
  let summaryRows = 2; // Subtotal + TOTAL
  if (tx.discount_amount > 0) summaryRows += 1;
  if (tx.tax_amount > 0) summaryRows += 1;
  const payRows = tx.payments.length > 1 ? tx.payments.length : 1;
  const totalsBlockH = 38 + summaryRows * 34 + 28 + payRows * 32 + 40 + (remainingDue > 0 ? 34 : 0) + 24;
  const footerBlockH = 56 + footerLines.length * 28 + 56;

  const CARD_H =
    headerBlockH +
    statusStripH +
    metaBlockH +
    itemsHeaderH +
    itemsBlockH +
    totalsBlockH +
    footerBlockH;
  const H = CARD_H + PAD_OUTER * 2 + 12;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia');
  }

  // Background canvas
  ctx.fillStyle = '#EEF3F1';
  ctx.fillRect(0, 0, W, H);

  // Card drop shadow + white receipt paper
  ctx.save();
  ctx.shadowColor = 'rgba(19, 78, 62, 0.14)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, CARD_X, PAD_OUTER, CARD_W, CARD_H, 26);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Clip inside card for clean emerald header
  ctx.save();
  drawRoundedRect(ctx, CARD_X, PAD_OUTER, CARD_W, CARD_H, 26);
  ctx.clip();

  // ── 1. EMERALD BRAND HEADER ──────────────────────────────────────────────
  const grad = ctx.createLinearGradient(CARD_X, PAD_OUTER, CARD_X + CARD_W, PAD_OUTER + headerBlockH);
  grad.addColorStop(0, '#0E3B2F');
  grad.addColorStop(1, '#1A624B');
  ctx.fillStyle = grad;
  ctx.fillRect(CARD_X, PAD_OUTER, CARD_W, headerBlockH);

  let y = PAD_OUTER + 46;
  // Small brand pill
  const pillW = 196;
  const pillH = 30;
  drawRoundedRect(ctx, W / 2 - pillW / 2, y - 22, pillW, pillH, 15);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fill();
  ctx.fillStyle = '#A7F3D0';
  ctx.font = `800 15px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('STRUK BELANJA RESMI', W / 2, y - 2);

  y += 42;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 32px ${FONT}`;
  ctx.fillText(storeName, W / 2, y);

  y += 28;
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = `500 20px ${FONT}`;
  for (const line of addressLines) {
    ctx.fillText(line, W / 2, y);
    y += 26;
  }
  if (storePhone) {
    ctx.fillStyle = '#D1FAE5';
    ctx.font = `700 20px ${FONT}`;
    ctx.fillText(`Telp / WA: ${storePhone}`, W / 2, y);
    y += 28;
  }
  if (headerLines.length > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = `italic 500 19px ${FONT}`;
    for (const line of headerLines) {
      ctx.fillText(line, W / 2, y);
      y += 26;
    }
  }

  // ── 2. QUEUE & STATUS STRIP ──────────────────────────────────────────────
  y = PAD_OUTER + headerBlockH;
  ctx.fillStyle = '#F7FAF9';
  ctx.fillRect(CARD_X, y, CARD_W, statusStripH);

  // Queue Badge on Left
  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748B';
  ctx.font = `700 15px ${FONT}`;
  ctx.fillText('NOMOR ANTRIAN', INNER_X, y + 28);
  ctx.fillStyle = '#134E3E';
  ctx.font = `900 28px ${MONO}`;
  ctx.fillText(`#${tx.queue_number}`, INNER_X, y + 58);

  // Status Pill on Right
  const statusLabel = formatTxStatusLabel(tx.status).toUpperCase();
  const statusColors =
    tx.status === 'COMPLETED'
      ? { bg: '#DCFCE7', text: '#166534' }
      : tx.status === 'CANCELLED'
        ? { bg: '#FEE2E2', text: '#991B1B' }
        : { bg: '#FEF3C7', text: '#92400E' };
  ctx.font = `800 18px ${FONT}`;
  const badgeTextW = ctx.measureText(statusLabel).width;
  const badgeW = badgeTextW + 34;
  const badgeH = 38;
  drawRoundedRect(ctx, RIGHT_X - badgeW, y + 18, badgeW, badgeH, 19);
  ctx.fillStyle = statusColors.bg;
  ctx.fill();
  ctx.fillStyle = statusColors.text;
  ctx.textAlign = 'center';
  ctx.fillText(statusLabel, RIGHT_X - badgeW / 2, y + 43);

  y += statusStripH;
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(CARD_X, y, CARD_W, 2);

  // ── 3. METADATA SECTION ──────────────────────────────────────────────────
  y += 32;
  const metaRows: Array<[string, string, boolean]> = [
    ['No. Nota', tx.receipt_no, true],
    ['Tanggal', `${formatDateId(tx.transacted_at)} • ${formatTimeId(tx.transacted_at)}`, false],
    ['Kasir', tx.cashier_name, false],
  ];
  if (tx.customer_name) {
    metaRows.push(['Pelanggan', tx.customer_name, false]);
  }

  for (const [label, val, isMono] of metaRows) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748B';
    ctx.font = `600 20px ${FONT}`;
    ctx.fillText(label, INNER_X, y);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#0F172A';
    ctx.font = isMono ? `800 20px ${MONO}` : `700 20px ${FONT}`;
    ctx.fillText(val, RIGHT_X, y);
    y += 36;
  }

  drawDashedLine(ctx, INNER_X, RIGHT_X, y - 8);
  y += 26;

  // ── 4. ITEMIZED LIST ─────────────────────────────────────────────────────
  ctx.textAlign = 'left';
  ctx.fillStyle = '#134E3E';
  ctx.font = `800 17px ${FONT}`;
  ctx.fillText(`RINCIAN BELANJA (${tx.total_items} ITEM)`, INNER_X, y);
  ctx.textAlign = 'right';
  ctx.fillText('SUBTOTAL', RIGHT_X, y);
  y += 24;

  for (const { item, nameLines } of itemLayouts) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = `700 23px ${FONT}`;
    for (let idx = 0; idx < nameLines.length; idx += 1) {
      ctx.fillText(nameLines[idx], INNER_X, y + 14);
      y += 30;
    }

    const qtyPriceStr =
      `${formatQtyText(item.qty, item.unit)}  ×  ${formatRp(item.unit_price)}` +
      (item.is_wholesale ? '  • Grosir' : '');
    ctx.fillStyle = '#475569';
    ctx.font = `600 20px ${FONT}`;
    ctx.fillText(qtyPriceStr, INNER_X, y + 10);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#0F172A';
    ctx.font = `800 22px ${FONT}`;
    ctx.fillText(formatRp(item.subtotal), RIGHT_X, y + 10);
    y += 34;

    if (item.discount_amount > 0) {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#DC2626';
      ctx.font = `600 18px ${FONT}`;
      ctx.fillText(`Diskon item: -${formatRp(item.discount_amount)}`, INNER_X, y + 4);
      y += 24;
    }

    // Subtle item separator
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(INNER_X, y + 2, INNER_W, 2);
    y += 14;
  }

  y += 12;

  // ── 5. TOTALS & PAYMENT SUMMARY BOX ──────────────────────────────────────
  const boxY = y;
  const boxH = totalsBlockH - 20;
  drawRoundedRect(ctx, INNER_X - 10, boxY, INNER_W + 20, boxH, 18);
  ctx.fillStyle = '#F2F9F6';
  ctx.fill();
  ctx.strokeStyle = '#CBE7DB';
  ctx.lineWidth = 2;
  ctx.stroke();

  let ty = boxY + 34;
  const drawSummaryRow = (
    label: string,
    value: string,
    opts?: { bold?: boolean; large?: boolean; color?: string; labelColor?: string },
  ) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = opts?.labelColor ?? (opts?.bold ? '#0F172A' : '#475569');
    ctx.font = `${opts?.bold ? 800 : 600} ${opts?.large ? 24 : 20}px ${FONT}`;
    ctx.fillText(label, INNER_X + 10, ty);

    ctx.textAlign = 'right';
    ctx.fillStyle = opts?.color ?? (opts?.bold ? '#134E3E' : '#0F172A');
    ctx.font = `${opts?.bold ? 900 : 700} ${opts?.large ? 28 : 21}px ${FONT}`;
    ctx.fillText(value, RIGHT_X - 10, ty);
    ty += opts?.large ? 40 : 34;
  };

  drawSummaryRow('Subtotal', formatRp(tx.subtotal));
  if (tx.discount_amount > 0) {
    drawSummaryRow('Diskon', `-${formatRp(tx.discount_amount)}`, { color: '#DC2626' });
  }
  if (tx.tax_amount > 0) {
    drawSummaryRow('Pajak / PPN', formatRp(tx.tax_amount));
  }

  drawDashedLine(ctx, INNER_X + 10, RIGHT_X - 10, ty - 14, '#A7D7C5');
  ty += 12;

  drawSummaryRow('TOTAL', formatRp(tx.total_amount), {
    bold: true,
    large: true,
    color: '#134E3E',
    labelColor: '#134E3E',
  });

  if (tx.payments.length > 1) {
    for (const p of tx.payments) {
      drawSummaryRow(`Bayar (${p.payment_method_name})`, formatRp(p.amount));
    }
  } else {
    drawSummaryRow(`Bayar (${tx.primary_payment})`, formatRp(tx.paid_amount));
  }

  if (remainingDue > 0 && tx.status !== 'CANCELLED') {
    drawSummaryRow('Sisa Tagihan', formatRp(remainingDue), {
      bold: true,
      color: '#DC2626',
      labelColor: '#DC2626',
    });
  } else {
    drawSummaryRow('Kembalian', formatRp(tx.change_amount), {
      bold: true,
      color: '#1F7A5A',
    });
  }

  // ── 6. FOOTER ────────────────────────────────────────────────────────────
  y = boxY + boxH + 40;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#134E3E';
  ctx.font = `800 21px ${FONT}`;
  for (const line of footerLines) {
    ctx.fillText(line, W / 2, y);
    y += 28;
  }

  y += 8;
  ctx.fillStyle = '#64748B';
  ctx.font = `500 16px ${FONT}`;
  ctx.fillText('Mohon periksa kembali barang belanjaan Anda.', W / 2, y);
  y += 22;
  ctx.fillStyle = '#94A3B8';
  ctx.font = `700 14px ${MONO}`;
  ctx.fillText('ARISCA POS • TOKO PLASTIK ARISCA', W / 2, y);

  ctx.restore();

  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  const safeReceiptNo = tx.receipt_no.replace(/[^a-zA-Z0-9_-]/g, '_');

  return {
    base64,
    dataUrl,
    filename: `Struk_${safeReceiptNo}.png`,
  };
}

/**
 * Generates clean, high-contrast printable HTML for Android PrintManager (PDF / Wi-Fi / Thermal service).
 */
export function buildReceiptPrintHtml(
  store: Store | undefined,
  tx: Transaction,
  paperWidth: 58 | 80 = 58,
): string {
  const storeName = (store?.name?.trim() || 'TOKO PLASTIK ARISCA').toUpperCase();
  const widthCss = paperWidth >= 80 ? '76mm' : '54mm';
  const remainingDue = Math.max(0, tx.total_amount - tx.paid_amount);
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const itemsHtml = tx.items
    .map(
      (item) => `
      <div class="item">
        <div class="item-name">${esc(item.product_name)}</div>
        <div class="row">
          <span class="muted">${esc(formatQtyText(item.qty, item.unit))} &times; ${esc(formatRp(item.unit_price))}${item.is_wholesale ? ' (Grosir)' : ''}</span>
          <span class="bold">${esc(formatRp(item.subtotal))}</span>
        </div>
        ${item.discount_amount > 0 ? `<div class="disc">Diskon: -${esc(formatRp(item.discount_amount))}</div>` : ''}
      </div>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <style>
    @page { margin: 3mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 6px;
      background: #ffffff;
      color: #000000;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 11px;
      line-height: 1.4;
    }
    .receipt {
      width: ${widthCss};
      max-width: 100%;
      margin: 0 auto;
    }
    .center { text-align: center; }
    .store-name { font-size: 15px; font-weight: 900; letter-spacing: 0.4px; }
    .muted { color: #333333; font-size: 10px; }
    .sep { border-top: 1px dashed #222; margin: 7px 0; }
    .sep-strong { border-top: 2px solid #000; margin: 7px 0; }
    .row { display: flex; justify-content: space-between; gap: 6px; align-items: baseline; }
    .bold { font-weight: 800; }
    .queue-box {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border: 1.5px solid #000;
      border-radius: 6px;
      padding: 4px 8px;
      margin: 6px 0;
    }
    .queue-no { font-size: 15px; font-weight: 900; font-family: monospace; }
    .status { font-size: 10px; font-weight: 800; text-transform: uppercase; }
    .item { margin-bottom: 6px; }
    .item-name { font-weight: 700; font-size: 11px; }
    .disc { font-size: 10px; font-style: italic; }
    .total-row { font-size: 14px; font-weight: 900; margin: 4px 0; }
    .footer { margin-top: 8px; text-align: center; font-size: 10.5px; font-weight: 700; }
  </style>
</head>
<body>
  <div class="receipt">
    <div class="center">
      <div class="store-name">${esc(storeName)}</div>
      ${store?.address ? `<div class="muted">${esc(store.address)}</div>` : ''}
      ${store?.phone ? `<div class="muted">Telp/WA: ${esc(store.phone)}</div>` : ''}
      ${store?.receipt_header ? `<div class="muted">${esc(store.receipt_header)}</div>` : ''}
    </div>

    <div class="queue-box">
      <span class="queue-no">ANTRIAN #${tx.queue_number}</span>
      <span class="status">${esc(formatTxStatusLabel(tx.status))}</span>
    </div>

    <div class="row"><span class="muted">No. Nota</span><span class="bold" style="font-family:monospace">${esc(tx.receipt_no)}</span></div>
    <div class="row"><span class="muted">Tanggal</span><span>${esc(formatDateId(tx.transacted_at))} ${esc(formatTimeId(tx.transacted_at))}</span></div>
    <div class="row"><span class="muted">Kasir</span><span>${esc(tx.cashier_name)}</span></div>
    ${tx.customer_name ? `<div class="row"><span class="muted">Pelanggan</span><span class="bold">${esc(tx.customer_name)}</span></div>` : ''}

    <div class="sep"></div>
    ${itemsHtml}
    <div class="sep-strong"></div>

    <div class="row"><span>Subtotal (${tx.total_items} item)</span><span>${esc(formatRp(tx.subtotal))}</span></div>
    ${tx.discount_amount > 0 ? `<div class="row"><span>Diskon</span><span>-${esc(formatRp(tx.discount_amount))}</span></div>` : ''}
    ${tx.tax_amount > 0 ? `<div class="row"><span>Pajak / PPN</span><span>${esc(formatRp(tx.tax_amount))}</span></div>` : ''}
    <div class="row total-row"><span>TOTAL</span><span>${esc(formatRp(tx.total_amount))}</span></div>
    <div class="sep"></div>
    ${
      tx.payments.length > 1
        ? tx.payments.map((p) => `<div class="row"><span>Bayar (${esc(p.payment_method_name)})</span><span>${esc(formatRp(p.amount))}</span></div>`).join('')
        : `<div class="row"><span>Bayar (${esc(tx.primary_payment)})</span><span class="bold">${esc(formatRp(tx.paid_amount))}</span></div>`
    }
    ${
      remainingDue > 0 && tx.status !== 'CANCELLED'
        ? `<div class="row bold"><span>Sisa Tagihan</span><span>${esc(formatRp(remainingDue))}</span></div>`
        : `<div class="row bold"><span>Kembalian</span><span>${esc(formatRp(tx.change_amount))}</span></div>`
    }

    <div class="sep"></div>
    <div class="footer">${esc(store?.receipt_footer?.trim() || DEFAULT_STORE_GREETING)}</div>
    <div class="center muted" style="margin-top:4px">Mohon periksa kembali barang belanjaan Anda</div>
  </div>
</body>
</html>`;
}
