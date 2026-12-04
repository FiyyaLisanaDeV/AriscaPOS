use crate::models::{TransactionStatus, WholesaleTier};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CartItemInput {
    pub product_id: String,
    pub variant_id: Option<String>,
    pub product_name: String,
    pub unit: String,
    pub qty: f64,
    pub base_sell_price: i64,
    pub cost_price: i64,
    pub line_discount: i64,
    pub wholesale_tiers: Vec<WholesaleTier>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PricedCartItem {
    pub product_id: String,
    pub variant_id: Option<String>,
    pub product_name: String,
    pub unit: String,
    pub qty: f64,
    pub unit_price: i64,
    pub cost_price: i64,
    pub is_wholesale: bool,
    pub line_discount: i64,
    pub subtotal: i64,
    pub line_cost: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CartCalculation {
    pub items: Vec<PricedCartItem>,
    pub total_items: i64,
    pub subtotal: i64,
    pub discount_amount: i64,
    pub tax_amount: i64,
    pub total_amount: i64,
    pub total_cost: i64,
    pub profit: i64,
    pub paid_amount: i64,
    pub change_amount: i64,
    pub remaining_due: i64,
    pub status: TransactionStatus,
}

/// Resolves the best (highest min_qty <= qty, preferring variant-specific on ties) wholesale tier price.
pub fn resolve_unit_price(
    base_sell_price: i64,
    qty: f64,
    tiers: &[WholesaleTier],
) -> (i64, bool) {
    let best = tiers
        .iter()
        .filter(|t| qty >= t.min_qty && t.min_qty > 0.0 && t.min_qty.is_finite())
        .max_by(|a, b| {
            let qty_cmp = a
                .min_qty
                .partial_cmp(&b.min_qty)
                .unwrap_or(std::cmp::Ordering::Equal);
            if qty_cmp != std::cmp::Ordering::Equal {
                return qty_cmp;
            }
            // Prefer variant-specific tier over product-wide tier on equal min_qty
            a.variant_id.is_some().cmp(&b.variant_id.is_some())
        });

    match best {
        Some(tier) => (tier.wholesale_price, true),
        None => (base_sell_price, false),
    }
}

/// Deterministic integer Rupiah cart calculation shared across Android, Windows & Web WASM.
pub fn calculate_cart(
    inputs: &[CartItemInput],
    order_discount: i64,
    tax_rate_bps: i64,
    paid_amount: i64,
) -> CartCalculation {
    let mut items = Vec::with_capacity(inputs.len());
    let mut subtotal: i64 = 0;
    let mut total_cost: i64 = 0;
    let mut total_items: i64 = 0;

    for inp in inputs {
        let qty = inp.qty.max(0.0);
        let (unit_price, is_wholesale) =
            resolve_unit_price(inp.base_sell_price, qty, &inp.wholesale_tiers);
        let gross = ((unit_price as f64) * qty).round() as i64;
        let line_disc = inp.line_discount.clamp(0, gross);
        let line_subtotal = gross - line_disc;
        let line_cost = ((inp.cost_price as f64) * qty).round() as i64;

        subtotal += line_subtotal;
        total_cost += line_cost;
        total_items += qty.ceil() as i64;

        items.push(PricedCartItem {
            product_id: inp.product_id.clone(),
            variant_id: inp.variant_id.clone(),
            product_name: inp.product_name.clone(),
            unit: inp.unit.clone(),
            qty,
            unit_price,
            cost_price: inp.cost_price,
            is_wholesale,
            line_discount: line_disc,
            subtotal: line_subtotal,
            line_cost,
        });
    }

    let safe_discount = order_discount.clamp(0, subtotal);
    let taxable_base = subtotal - safe_discount;
    let tax_amount = if tax_rate_bps > 0 {
        ((taxable_base as i128 * tax_rate_bps as i128) + 5_000) / 10_000
    } else {
        0
    } as i64;

    let total_amount = taxable_base + tax_amount;
    let profit = taxable_base - total_cost;
    let safe_paid = paid_amount.max(0);

    let (status, change_amount, remaining_due) = if safe_paid <= 0 && total_amount > 0 {
        (TransactionStatus::Unpaid, 0, total_amount)
    } else if safe_paid < total_amount {
        (TransactionStatus::Partial, 0, total_amount - safe_paid)
    } else {
        (TransactionStatus::Completed, safe_paid - total_amount, 0)
    };

    CartCalculation {
        items,
        total_items,
        subtotal,
        discount_amount: safe_discount,
        tax_amount,
        total_amount,
        total_cost,
        profit,
        paid_amount: safe_paid,
        change_amount,
        remaining_due,
        status,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tier(min_qty: f64, price: i64) -> WholesaleTier {
        WholesaleTier {
            id: "t1".into(),
            product_id: "p1".into(),
            variant_id: None,
            min_qty,
            wholesale_price: price,
        }
    }

    #[test]
    fn applies_highest_matching_wholesale_tier() {
        let tiers = vec![tier(5.0, 26_000), tier(10.0, 24_000)];
        assert_eq!(resolve_unit_price(28_000, 3.0, &tiers), (28_000, false));
        assert_eq!(resolve_unit_price(28_000, 5.0, &tiers), (26_000, true));
        assert_eq!(resolve_unit_price(28_000, 12.0, &tiers), (24_000, true));
    }

    #[test]
    fn calculates_completed_partial_and_unpaid_accurately() {
        // Mirrors screenshot #2187: 1x 1,100,000 + 3x 115,000 = 1,445,000
        let inputs = vec![
            CartItemInput {
                product_id: "p1".into(),
                variant_id: None,
                product_name: "kantong atom 15 bening (krg)".into(),
                unit: "krg".into(),
                qty: 1.0,
                base_sell_price: 1_100_000,
                cost_price: 980_000,
                line_discount: 0,
                wholesale_tiers: vec![],
            },
            CartItemInput {
                product_id: "p2".into(),
                variant_id: None,
                product_name: "tissu see u roll (dos)".into(),
                unit: "dos".into(),
                qty: 3.0,
                base_sell_price: 115_000,
                cost_price: 95_000,
                line_discount: 0,
                wholesale_tiers: vec![],
            },
        ];

        let completed = calculate_cart(&inputs, 0, 0, 1_500_000);
        assert_eq!(completed.total_items, 4);
        assert_eq!(completed.total_amount, 1_445_000);
        assert_eq!(completed.change_amount, 55_000);
        assert_eq!(completed.profit, 180_000);
        assert_eq!(completed.status, TransactionStatus::Completed);

        let partial = calculate_cart(&inputs, 0, 0, 500_000);
        assert_eq!(partial.status, TransactionStatus::Partial);
        assert_eq!(partial.remaining_due, 945_000);

        let unpaid = calculate_cart(&inputs, 0, 0, 0);
        assert_eq!(unpaid.status, TransactionStatus::Unpaid);
        assert_eq!(unpaid.remaining_due, 1_445_000);
    }
}
