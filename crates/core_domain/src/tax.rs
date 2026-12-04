use serde::{Deserialize, Serialize};

/// Indonesian Store Tax Schemes (PP 55/2022 & PMK 131/2024).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TaxScheme {
    /// Wajib Pajak Orang Pribadi UMKM: Rp 500.000.000 omzet pertama/tahun bebas PPh,
    /// sisanya dikenakan PPh Final 0,5% (PP 55/2022, masa berlaku 7 tahun).
    UmkmOp,
    /// Wajib Pajak Badan UMKM (CV/PT/Koperasi): PPh Final 0,5% dari rupiah pertama
    /// (tanpa batas bebas Rp 500 juta).
    UmkmBadan,
    /// Pengusaha Kena Pajak (PKP) / Tarif Umum: wajib pungut PPN sesuai PMK 131/2024
    /// (DPP Nilai Lain 11/12 x 12% = efektif 11% untuk barang non-mewah) + pembukuan.
    PkpUmum,
}

/// Annual non-taxable gross turnover threshold for Individual UMKM (PP 55/2022): Rp 500,000,000.
pub const UMKM_OP_EXEMPT_THRESHOLD_RP: i64 = 500_000_000;
/// Annual PKP mandatory registration threshold: Rp 4,800,000,000.
pub const PKP_TURNOVER_THRESHOLD_RP: i64 = 4_800_000_000;
/// PPh Final UMKM rate in basis points: 0.50% = 50 bps.
pub const UMKM_PPH_FINAL_BPS: i64 = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MonthlyUmkmTaxCalc {
    pub month: u8,
    pub gross_turnover: i64,
    pub cumulative_turnover: i64,
    pub exempt_portion: i64,
    pub taxable_turnover: i64,
    pub pph_final_due: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VatPmk131Calc {
    pub selling_price_dpp: i64,
    pub dpp_nilai_lain: i64,
    pub vat_rate_bps: i64,
    pub vat_amount: i64,
    pub coretax_tx_code: String,
}

/// Computes exact monthly PPh Final UMKM (PP 55/2022) across 12 months of a fiscal year,
/// accurately handling mid-month crossing of the Rp 500,000,000 exemption for `TaxScheme::UmkmOp`.
pub fn compute_annual_umkm_pph(scheme: TaxScheme, monthly_turnover: [i64; 12]) -> Vec<MonthlyUmkmTaxCalc> {
    let mut cumulative: i64 = 0;
    let mut rows = Vec::with_capacity(12);

    for (idx, raw_gross) in monthly_turnover.iter().enumerate() {
        let gross = (*raw_gross).max(0);
        let prev_cum = cumulative;
        cumulative += gross;

        let (exempt, taxable, pph_due) = match scheme {
            TaxScheme::UmkmOp => {
                let remaining_exempt = (UMKM_OP_EXEMPT_THRESHOLD_RP - prev_cum).max(0);
                let exempt_part = gross.min(remaining_exempt);
                let taxable_part = gross - exempt_part;
                // 0.5% = 5 / 1000 (integer rounding to nearest Rupiah)
                let due = (taxable_part * UMKM_PPH_FINAL_BPS + 5_000) / 10_000;
                (exempt_part, taxable_part, due)
            }
            TaxScheme::UmkmBadan => {
                let due = (gross * UMKM_PPH_FINAL_BPS + 5_000) / 10_000;
                (0, gross, due)
            }
            TaxScheme::PkpUmum => (0, 0, 0),
        };

        rows.push(MonthlyUmkmTaxCalc {
            month: (idx + 1) as u8,
            gross_turnover: gross,
            cumulative_turnover: cumulative,
            exempt_portion: exempt,
            taxable_turnover: taxable,
            pph_final_due: pph_due,
        });
    }

    rows
}

/// Computes Indonesian VAT under PMK 131/2024:
/// - Non-luxury retail goods: DPP Nilai Lain = 11/12 * selling_price, PPN = 12% * DPP Nilai Lain (effective 11%), Coretax code "04".
/// - Luxury goods (PPnBM): full DPP = selling_price, PPN = 12%, Coretax code "01".
pub fn compute_pmk131_vat(selling_price_dpp: i64, is_luxury: bool) -> VatPmk131Calc {
    let dpp = selling_price_dpp.max(0);
    if is_luxury {
        let vat = (dpp * 12 + 50) / 100;
        VatPmk131Calc {
            selling_price_dpp: dpp,
            dpp_nilai_lain: dpp,
            vat_rate_bps: 1200,
            vat_amount: vat,
            coretax_tx_code: "01".to_string(),
        }
    } else {
        // DPP Nilai Lain = (11 / 12) * dpp
        let dpp_lain = (dpp * 11 + 6) / 12;
        // PPN = 12% * dpp_lain -> exact effective 11% of dpp
        let vat = (dpp_lain * 12 + 50) / 100;
        VatPmk131Calc {
            selling_price_dpp: dpp,
            dpp_nilai_lain: dpp_lain,
            vat_rate_bps: 1100,
            vat_amount: vat,
            coretax_tx_code: "04".to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn umkm_op_exempts_first_500m_and_taxes_only_excess_mid_month() {
        let mut months = [0i64; 12];
        months[0] = 200_000_000; // cum 200M -> 0 tax
        months[1] = 250_000_000; // cum 450M -> 0 tax
        months[2] = 100_000_000; // cum 550M -> 50M exempt, 50M taxable -> Rp 250,000
        months[3] = 80_000_000;  // cum 630M -> 80M taxable -> Rp 400,000

        let rows = compute_annual_umkm_pph(TaxScheme::UmkmOp, months);
        assert_eq!(rows[0].pph_final_due, 0);
        assert_eq!(rows[1].pph_final_due, 0);
        assert_eq!(rows[2].exempt_portion, 50_000_000);
        assert_eq!(rows[2].taxable_turnover, 50_000_000);
        assert_eq!(rows[2].pph_final_due, 250_000);
        assert_eq!(rows[3].pph_final_due, 400_000);
    }

    #[test]
    fn umkm_badan_taxes_from_first_rupiah() {
        let mut months = [0i64; 12];
        months[0] = 100_000_000;
        let rows = compute_annual_umkm_pph(TaxScheme::UmkmBadan, months);
        assert_eq!(rows[0].exempt_portion, 0);
        assert_eq!(rows[0].pph_final_due, 500_000);
    }

    #[test]
    fn pmk131_non_luxury_uses_dpp_nilai_lain_11_over_12_and_code_04() {
        let calc = compute_pmk131_vat(120_000, false);
        assert_eq!(calc.dpp_nilai_lain, 110_000);
        assert_eq!(calc.vat_amount, 13_200); // 12% x 110,000 = 11% x 120,000
        assert_eq!(calc.coretax_tx_code, "04");
    }
}
