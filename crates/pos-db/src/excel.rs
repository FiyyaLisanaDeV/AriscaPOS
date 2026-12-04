use crate::{AuthContext, Database};
use pos_core::rbac::{Permission, require_permission};
use pos_core::{DomainError, DomainResult};
use rust_xlsxwriter::{Format, Workbook};
use std::path::Path;

impl Database {
    /// Exports transaction recap to an Excel `.xlsx` file (`Laporan -> Export Data Transaksi ke Excel`).
    pub fn export_transactions_xlsx(
        &self,
        ctx: &AuthContext,
        dest_path: impl AsRef<Path>,
    ) -> DomainResult<usize> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ExportExcel)?;
        let txs = self.list_transactions(ctx, &crate::transactions::TransactionListQuery {
            limit: Some(5000),
            ..Default::default()
        })?;

        let mut workbook = Workbook::new();
        let sheet = workbook.add_worksheet();
        sheet.set_name("Rekap Transaksi").map_err(map_xlsx)?;

        let header_fmt = Format::new()
            .set_bold()
            .set_background_color(0x134E3E)
            .set_font_color(0xFFFFFF);
        let currency_fmt = Format::new().set_num_format("\"Rp \"#,##0");

        let headers = [
            "No Nota",
            "Antrian",
            "Tanggal",
            "Kasir",
            "Pelanggan",
            "Status",
            "Metode Bayar",
            "Jumlah Item",
            "Total Harga",
            "Modal",
            "Profit",
        ];
        for (col, title) in headers.iter().enumerate() {
            sheet
                .write_string_with_format(0, col as u16, *title, &header_fmt)
                .map_err(map_xlsx)?;
        }

        for (idx, tx) in txs.iter().enumerate() {
            let row = (idx + 1) as u32;
            sheet.write_string(row, 0, &tx.receipt_no).map_err(map_xlsx)?;
            sheet.write_number(row, 1, tx.queue_number as f64).map_err(map_xlsx)?;
            sheet.write_string(row, 2, &tx.transacted_at).map_err(map_xlsx)?;
            sheet.write_string(row, 3, &tx.cashier_name).map_err(map_xlsx)?;
            sheet
                .write_string(row, 4, tx.customer_name.as_deref().unwrap_or("-"))
                .map_err(map_xlsx)?;
            sheet.write_string(row, 5, tx.status.as_str()).map_err(map_xlsx)?;
            sheet.write_string(row, 6, &tx.primary_payment).map_err(map_xlsx)?;
            sheet.write_number(row, 7, tx.total_items as f64).map_err(map_xlsx)?;
            sheet
                .write_number_with_format(row, 8, tx.total_amount as f64, &currency_fmt)
                .map_err(map_xlsx)?;
            sheet
                .write_number_with_format(row, 9, tx.total_cost.unwrap_or(0) as f64, &currency_fmt)
                .map_err(map_xlsx)?;
            sheet
                .write_number_with_format(row, 10, tx.profit.unwrap_or(0) as f64, &currency_fmt)
                .map_err(map_xlsx)?;
        }

        sheet.autofit();
        workbook.save(dest_path).map_err(map_xlsx)?;
        Ok(txs.len())
    }

    /// Exports product stock history to `.xlsx` (`Detail Stok -> Export` button).
    pub fn export_stock_movements_xlsx(
        &self,
        ctx: &AuthContext,
        product_id: Option<&str>,
        dest_path: impl AsRef<Path>,
    ) -> DomainResult<usize> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ExportExcel)?;
        let movements = self.list_stock_movements(ctx, product_id, None, None, None)?;

        let mut workbook = Workbook::new();
        let sheet = workbook.add_worksheet();
        sheet.set_name("Riwayat Stok").map_err(map_xlsx)?;

        let header_fmt = Format::new()
            .set_bold()
            .set_background_color(0x134E3E)
            .set_font_color(0xFFFFFF);

        let headers = ["Tanggal", "Produk", "Jenis", "Perubahan", "Stok Akhir", "Petugas", "Catatan"];
        for (col, title) in headers.iter().enumerate() {
            sheet
                .write_string_with_format(0, col as u16, *title, &header_fmt)
                .map_err(map_xlsx)?;
        }

        for (idx, m) in movements.iter().enumerate() {
            let row = (idx + 1) as u32;
            sheet.write_string(row, 0, &m.created_at).map_err(map_xlsx)?;
            sheet
                .write_string(row, 1, m.product_name.as_deref().unwrap_or(&m.product_id))
                .map_err(map_xlsx)?;
            sheet.write_string(row, 2, m.movement_type.as_str()).map_err(map_xlsx)?;
            sheet.write_number(row, 3, m.qty_delta).map_err(map_xlsx)?;
            sheet.write_number(row, 4, m.stock_after).map_err(map_xlsx)?;
            sheet
                .write_string(row, 5, m.user_name.as_deref().unwrap_or(&m.user_id))
                .map_err(map_xlsx)?;
            sheet.write_string(row, 6, &m.note).map_err(map_xlsx)?;
        }

        sheet.autofit();
        workbook.save(dest_path).map_err(map_xlsx)?;
        Ok(movements.len())
    }
}

fn map_xlsx(e: rust_xlsxwriter::XlsxError) -> DomainError {
    DomainError::Internal(format!("Excel export error: {e}"))
}
