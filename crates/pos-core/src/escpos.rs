use crate::models::{ShippingLabel, Store, Transaction};

pub fn format_rupiah(amount: i64) -> String {
    let neg = amount < 0;
    let abs = amount.unsigned_abs().to_string();
    let mut out = String::new();
    for (idx, ch) in abs.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    let formatted: String = out.chars().rev().collect();
    if neg {
        format!("-Rp. {formatted}")
    } else {
        format!("Rp. {formatted}")
    }
}

fn pad_line(left: &str, right: &str, width: usize) -> String {
    let l_len = left.chars().count();
    let r_len = right.chars().count();
    if l_len + r_len + 1 >= width {
        format!("{left} {right}")
    } else {
        format!("{left}{}{right}", " ".repeat(width - l_len - r_len))
    }
}

fn center_line(text: &str, width: usize) -> String {
    let len = text.chars().count();
    if len >= width {
        text.to_string()
    } else {
        let pad = (width - len) / 2;
        format!("{}{text}", " ".repeat(pad))
    }
}

/// Formats a crisp plain-text receipt (32 cols for 58mm, 48 cols for 80mm) for ESC/POS thermal printers.
pub fn format_receipt_text(store: &Store, tx: &Transaction, cols: usize) -> String {
    let sep = "-".repeat(cols);
    let dbl = "=".repeat(cols);
    let mut lines = Vec::new();

    lines.push(dbl.clone());
    lines.push(center_line(&store.name.to_uppercase(), cols));
    if !store.address.is_empty() {
        lines.push(center_line(&store.address, cols));
    }
    if !store.phone.is_empty() {
        lines.push(center_line(&format!("Telp/WA: {}", store.phone), cols));
    }
    if !store.receipt_header.is_empty() {
        lines.push(center_line(&store.receipt_header, cols));
    }
    lines.push(dbl.clone());

    let clean_time = tx
        .transacted_at
        .chars()
        .take(16)
        .collect::<String>()
        .replace('T', " ");
    let status_lbl = match tx.status.as_str() {
        "COMPLETED" => "LUNAS",
        "PARTIAL" => "CICILAN / DP",
        "UNPAID" => "BELUM BAYAR",
        "CANCELLED" => "DIBATALKAN",
        other => other,
    };

    lines.push(pad_line(&format!("ANTRIAN #{}", tx.queue_number), status_lbl, cols));
    lines.push(pad_line("Nota:", &tx.receipt_no, cols));
    lines.push(pad_line("Tgl :", &clean_time, cols));
    lines.push(pad_line("Kasir:", &tx.cashier_name, cols));
    if let Some(cust) = &tx.customer_name {
        lines.push(pad_line("Pembeli:", cust, cols));
    }
    lines.push(sep.clone());

    for item in &tx.items {
        lines.push(item.product_name.clone());
        let qty_str = if (item.qty - item.qty.round()).abs() < 1e-6 {
            format!("{} {}", item.qty as i64, item.unit)
        } else {
            format!("{:.2} {}", item.qty, item.unit)
        };
        let left = format!("  {qty_str} x {}", format_rupiah(item.unit_price));
        let right = format_rupiah(item.subtotal);
        lines.push(pad_line(&left, &right, cols));
        if item.discount_amount > 0 {
            lines.push(pad_line("  Diskon item", &format!("-{}", format_rupiah(item.discount_amount)), cols));
        }
    }

    lines.push(dbl.clone());
    lines.push(pad_line(&format!("Subtotal ({} item)", tx.total_items), &format_rupiah(tx.subtotal), cols));
    if tx.discount_amount > 0 {
        lines.push(pad_line("Diskon", &format!("-{}", format_rupiah(tx.discount_amount)), cols));
    }
    if tx.tax_amount > 0 {
        lines.push(pad_line("Pajak / PPN", &format_rupiah(tx.tax_amount), cols));
    }
    lines.push(pad_line("TOTAL", &format_rupiah(tx.total_amount), cols));
    lines.push(sep.clone());
    if !tx.payments.is_empty() {
        for p in &tx.payments {
            lines.push(pad_line(
                &format!("Bayar ({})", p.payment_method_name),
                &format_rupiah(p.amount),
                cols,
            ));
        }
        if tx.payments.len() > 1 {
            lines.push(pad_line("Total Diterima", &format_rupiah(tx.paid_amount), cols));
        }
    } else {
        lines.push(pad_line(&format!("Bayar ({})", tx.primary_payment), &format_rupiah(tx.paid_amount), cols));
    }
    let remaining = (tx.total_amount - tx.paid_amount).max(0);
    if remaining > 0 && tx.status.as_str() != "CANCELLED" {
        lines.push(pad_line("Sisa Tagihan", &format_rupiah(remaining), cols));
    } else {
        lines.push(pad_line("Kembalian", &format_rupiah(tx.change_amount), cols));
    }
    lines.push(sep);
    let footer = if store.receipt_footer.trim().is_empty() {
        "Terima kasih telah berbelanja di Toko Plastik Arisca"
    } else {
        store.receipt_footer.trim()
    };
    lines.push(center_line(footer, cols));
    lines.push(center_line("Mohon periksa kembali barang Anda", cols));

    lines.join("\n")
}

/// Converts text receipt into raw ESC/POS bytes (Init + Text + Feed + Partial Cut).
pub fn build_receipt_escpos(store: &Store, tx: &Transaction, cols: usize) -> Vec<u8> {
    let mut bytes = Vec::new();
    // ESC @ (Initialize printer)
    bytes.extend_from_slice(&[0x1B, 0x40]);
    bytes.extend_from_slice(format_receipt_text(store, tx, cols).as_bytes());
    bytes.extend_from_slice(b"\n\n\n");
    // GS V 1 (Partial cut)
    bytes.extend_from_slice(&[0x1D, 0x56, 0x01]);
    bytes
}

/// Builds ESC/POS queue ticket (`ANTRIAN` button in Detail Transaksi).
pub fn build_queue_ticket_escpos(store: &Store, tx: &Transaction) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&[0x1B, 0x40]);
    // Center align
    bytes.extend_from_slice(&[0x1B, 0x61, 0x01]);
    bytes.extend_from_slice(format!("{}\n", store.name).as_bytes());
    bytes.extend_from_slice(b"NOMOR ANTRIAN\n");
    // Double width + double height
    bytes.extend_from_slice(&[0x1D, 0x21, 0x11]);
    bytes.extend_from_slice(format!("#{}\n", tx.queue_number).as_bytes());
    // Normal size
    bytes.extend_from_slice(&[0x1D, 0x21, 0x00]);
    bytes.extend_from_slice(format!("Nota: {} | Item: {}\n\n\n", tx.receipt_no, tx.total_items).as_bytes());
    bytes.extend_from_slice(&[0x1D, 0x56, 0x01]);
    bytes
}

/// Builds ESC/POS shipping label (`Cetak Resi`).
pub fn build_shipping_label_escpos(store: &Store, label: &ShippingLabel) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&[0x1B, 0x40]);
    bytes.extend_from_slice(b"================================\n");
    bytes.extend_from_slice(format!("PENGIRIM : {}\n", store.name).as_bytes());
    bytes.extend_from_slice(format!("EKSPEDISI: {}\n", label.courier_name).as_bytes());
    bytes.extend_from_slice(format!("NO RESI  : {}\n", label.awb_number).as_bytes());
    bytes.extend_from_slice(b"--------------------------------\n");
    bytes.extend_from_slice(format!("PENERIMA : {}\n", label.recipient_name).as_bytes());
    if !label.notes.is_empty() {
        bytes.extend_from_slice(format!("CATATAN  : {}\n", label.notes).as_bytes());
    }
    bytes.extend_from_slice(b"================================\n\n\n");
    bytes.extend_from_slice(&[0x1D, 0x56, 0x01]);
    bytes
}
