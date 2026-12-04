use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CostingScope {
    Global,
    Unit,
    Category,
    CategoryUnit,
    Product,
    Variant,
}

impl CostingScope {
    pub fn as_str(&self) -> &'static str {
        match self {
            CostingScope::Global => "GLOBAL",
            CostingScope::Category => "CATEGORY",
            CostingScope::Unit => "UNIT",
            CostingScope::CategoryUnit => "CATEGORY_UNIT",
            CostingScope::Product => "PRODUCT",
            CostingScope::Variant => "VARIANT",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.to_uppercase().as_str() {
            "VARIANT" => CostingScope::Variant,
            "PRODUCT" => CostingScope::Product,
            "CATEGORY_UNIT" => CostingScope::CategoryUnit,
            "CATEGORY" => CostingScope::Category,
            "UNIT" => CostingScope::Unit,
            _ => CostingScope::Global,
        }
    }

    /// Precedence weight: Variant > Product > Category+Unit > Category > Unit > Global
    pub fn specificity_rank(&self) -> u8 {
        match self {
            CostingScope::Variant => 6,
            CostingScope::Product => 5,
            CostingScope::CategoryUnit => 4,
            CostingScope::Category => 3,
            CostingScope::Unit => 2,
            CostingScope::Global => 1,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PricingModel {
    /// SellPrice = Cost * (1 + bps / 10000)
    PercentageMarkup,
    /// SellPrice = Cost + FixedMarginRp
    FixedMarginRp,
    /// SellPrice = Cost / (1 - target_margin_bps / 10000)
    TargetGrossMarginPct,
}

impl PricingModel {
    pub fn as_str(&self) -> &'static str {
        match self {
            PricingModel::PercentageMarkup => "PERCENTAGE_MARKUP",
            PricingModel::FixedMarginRp => "FIXED_MARGIN_RP",
            PricingModel::TargetGrossMarginPct => "TARGET_GROSS_MARGIN_PCT",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.to_uppercase().as_str() {
            "FIXED_MARGIN_RP" => PricingModel::FixedMarginRp,
            "TARGET_GROSS_MARGIN_PCT" => PricingModel::TargetGrossMarginPct,
            _ => PricingModel::PercentageMarkup,
        }
    }
}

fn default_min_qty() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CostingRule {
    pub id: String,
    pub store_id: String,
    pub name: String,
    pub scope_type: CostingScope,
    pub category_id: Option<String>,
    pub unit_name: Option<String>,
    pub product_id: Option<String>,
    #[serde(default)]
    pub variant_name: Option<String>,
    #[serde(default = "default_min_qty")]
    pub min_qty: f64,
    pub pricing_model: PricingModel,
    pub value_num: i64,
    pub min_margin_floor_bps: i64,
    pub rounding_step_rp: i64,
    pub priority: i64,
    pub is_active: bool,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CostingEvaluation {
    pub min_qty: f64,
    pub cost_price: i64,
    pub sell_price: i64,
    pub margin_rp: i64,
    pub margin_bps: i64,
    pub floor_enforced: bool,
    pub applied_rule_id: Option<String>,
    pub applied_rule_name: Option<String>,
}

fn matches_scope(
    r: &CostingRule,
    product_id: Option<&str>,
    variant_name: Option<&str>,
    category_id: Option<&str>,
    unit_norm: &str,
) -> bool {
    match r.scope_type {
        CostingScope::Variant => {
            let prod_ok = r
                .product_id
                .as_deref()
                .map(|pid| Some(pid) == product_id)
                .unwrap_or(true);
            let var_ok = match (r.variant_name.as_deref(), variant_name) {
                (Some(pattern), Some(actual)) if !pattern.trim().is_empty() => {
                    actual.trim().to_lowercase().contains(&pattern.trim().to_lowercase())
                }
                _ => false,
            };
            prod_ok && var_ok
        }
        CostingScope::Product => product_id.is_some() && r.product_id.as_deref() == product_id,
        CostingScope::CategoryUnit => {
            category_id.is_some()
                && r.category_id.as_deref() == category_id
                && r.unit_name
                    .as_deref()
                    .map(|u| u.trim().to_lowercase() == unit_norm)
                    .unwrap_or(false)
        }
        CostingScope::Category => category_id.is_some() && r.category_id.as_deref() == category_id,
        CostingScope::Unit => r
            .unit_name
            .as_deref()
            .map(|u| u.trim().to_lowercase() == unit_norm)
            .unwrap_or(false),
        CostingScope::Global => true,
    }
}

/// Selects the highest-precedence matching rule for `(product_id, variant_name, category_id, unit, qty)`.
/// Precedence: `Variant > Product > CategoryUnit > Category > Unit > Global`, then highest qualifying `min_qty`, then `priority`.
pub fn resolve_matching_rule_full<'a>(
    rules: &'a [CostingRule],
    product_id: Option<&str>,
    variant_name: Option<&str>,
    category_id: Option<&str>,
    unit: &str,
    qty: f64,
) -> Option<&'a CostingRule> {
    let unit_norm = unit.trim().to_lowercase();
    let eff_qty = qty.max(1.0);

    rules
        .iter()
        .filter(|r| r.is_active && r.min_qty.max(1.0) <= eff_qty)
        .filter(|r| matches_scope(r, product_id, variant_name, category_id, &unit_norm))
        .max_by(|a, b| {
            a.scope_type
                .specificity_rank()
                .cmp(&b.scope_type.specificity_rank())
                .then_with(|| {
                    a.min_qty
                        .partial_cmp(&b.min_qty)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| a.priority.cmp(&b.priority))
        })
}

pub fn resolve_matching_rule<'a>(
    rules: &'a [CostingRule],
    product_id: Option<&str>,
    category_id: Option<&str>,
    unit: &str,
) -> Option<&'a CostingRule> {
    resolve_matching_rule_full(rules, product_id, None, category_id, unit, 1.0)
}

/// Deterministic integer-Rupiah Dynamic Costing Engine with Absolute Margin Floor Guardrail.
pub fn compute_dynamic_sell_price(cost_price: i64, rule: &CostingRule) -> CostingEvaluation {
    let safe_cost = cost_price.max(0);
    if safe_cost == 0 {
        return CostingEvaluation {
            min_qty: rule.min_qty.max(1.0),
            cost_price: 0,
            sell_price: 0,
            margin_rp: 0,
            margin_bps: 0,
            floor_enforced: false,
            applied_rule_id: Some(rule.id.clone()),
            applied_rule_name: Some(rule.name.clone()),
        };
    }

    let raw_price: i64 = match rule.pricing_model {
        PricingModel::PercentageMarkup => {
            ((safe_cost as i128 * (10_000 + rule.value_num as i128) + 9_999) / 10_000) as i64
        }
        PricingModel::FixedMarginRp => safe_cost.saturating_add(rule.value_num),
        PricingModel::TargetGrossMarginPct => {
            let clamped = rule.value_num.clamp(0, 9_500);
            let denom = (10_000 - clamped) as i128;
            ((safe_cost as i128 * 10_000 + (denom - 1)) / denom) as i64
        }
    };

    let floor_price = ((safe_cost as i128 * (10_000 + rule.min_margin_floor_bps.max(0) as i128)
        + 9_999)
        / 10_000) as i64;
    let floor_enforced = raw_price < floor_price;
    let protected = raw_price.max(floor_price);

    let step = rule.rounding_step_rp.max(1);
    let rounded = ((protected + step - 1) / step) * step;

    let margin_rp = rounded - safe_cost;
    let margin_bps = if rounded > 0 {
        ((margin_rp as i128 * 10_000) / rounded as i128) as i64
    } else {
        0
    };

    CostingEvaluation {
        min_qty: rule.min_qty.max(1.0),
        cost_price: safe_cost,
        sell_price: rounded,
        margin_rp,
        margin_bps,
        floor_enforced,
        applied_rule_id: Some(rule.id.clone()),
        applied_rule_name: Some(rule.name.clone()),
    }
}

pub fn evaluate_product_costing(
    rules: &[CostingRule],
    product_id: Option<&str>,
    category_id: Option<&str>,
    unit: &str,
    cost_price: i64,
) -> Option<CostingEvaluation> {
    let rule = resolve_matching_rule_full(rules, product_id, None, category_id, unit, 1.0)?;
    Some(compute_dynamic_sell_price(cost_price, rule))
}

/// Evaluates all distinct `min_qty > 1` wholesale tiers applicable to the given item/variant.
pub fn evaluate_multi_qty_tiers(
    rules: &[CostingRule],
    product_id: Option<&str>,
    variant_name: Option<&str>,
    category_id: Option<&str>,
    unit: &str,
    cost_price: i64,
) -> Vec<CostingEvaluation> {
    let unit_norm = unit.trim().to_lowercase();
    let mut distinct_qtys: Vec<f64> = rules
        .iter()
        .filter(|r| r.is_active && r.min_qty > 1.0)
        .filter(|r| matches_scope(r, product_id, variant_name, category_id, &unit_norm))
        .map(|r| r.min_qty)
        .collect();
    distinct_qtys.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    distinct_qtys.dedup_by(|a, b| (*a - *b).abs() < 0.001);

    let mut out = Vec::new();
    for q in distinct_qtys {
        if let Some(rule) = resolve_matching_rule_full(rules, product_id, variant_name, category_id, unit, q) {
            let mut ev = compute_dynamic_sell_price(cost_price, rule);
            ev.min_qty = q;
            out.push(ev);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_rule(
        id: &str,
        scope: CostingScope,
        cat: Option<&str>,
        unit: Option<&str>,
        model: PricingModel,
        val: i64,
        floor_bps: i64,
        round_rp: i64,
    ) -> CostingRule {
        CostingRule {
            id: id.into(),
            store_id: "s1".into(),
            name: id.into(),
            scope_type: scope,
            category_id: cat.map(str::to_string),
            unit_name: unit.map(str::to_string),
            product_id: None,
            variant_name: None,
            min_qty: 1.0,
            pricing_model: model,
            value_num: val,
            min_margin_floor_bps: floor_bps,
            rounding_step_rp: round_rp,
            priority: 100,
            is_active: true,
            created_by: "owner".into(),
            created_at: "2026-12-02".into(),
            updated_at: "2026-12-02".into(),
        }
    }

    #[test]
    fn resolves_category_unit_over_category_and_global() {
        let rules = vec![
            mk_rule("global", CostingScope::Global, None, None, PricingModel::PercentageMarkup, 1500, 500, 100),
            mk_rule("cat", CostingScope::Category, Some("cat-gelas"), None, PricingModel::PercentageMarkup, 2000, 500, 100),
            mk_rule("cat-unit", CostingScope::CategoryUnit, Some("cat-gelas"), Some("Bks"), PricingModel::FixedMarginRp, 2000, 500, 100),
        ];

        let eval = evaluate_product_costing(&rules, None, Some("cat-gelas"), "bks", 7_500).unwrap();
        assert_eq!(eval.applied_rule_id.as_deref(), Some("cat-unit"));
        assert_eq!(eval.sell_price, 9_500);
        assert!(!eval.floor_enforced);
    }

    #[test]
    fn resolves_variant_and_multi_qty_wholesale_tiers() {
        let mut r_global = mk_rule("global", CostingScope::Global, None, None, PricingModel::PercentageMarkup, 2000, 500, 100);
        let mut r_var = mk_rule("var-16oz", CostingScope::Variant, None, None, PricingModel::PercentageMarkup, 2500, 500, 100);
        r_var.variant_name = Some("16 Oz".into());
        let mut r_qty20 = mk_rule("qty-20", CostingScope::Category, Some("cat-gelas"), None, PricingModel::PercentageMarkup, 1200, 500, 100);
        r_qty20.min_qty = 20.0;
        r_global.min_qty = 1.0;

        let rules = vec![r_global, r_var, r_qty20];

        // Variant rule wins over Category & Global at qty=1 (10,000 + 25% = 12,500)
        let retail_var = resolve_matching_rule_full(&rules, Some("p1"), Some("Ukuran 16 Oz"), Some("cat-gelas"), "bks", 1.0).unwrap();
        assert_eq!(compute_dynamic_sell_price(10_000, retail_var).sell_price, 12_500);

        // Multi-qty wholesale tier at min_qty=20 evaluates cleanly for non-variant SKU (10,000 + 12% = 11,200)
        let tiers = evaluate_multi_qty_tiers(&rules, Some("p2"), None, Some("cat-gelas"), "bks", 10_000);
        assert_eq!(tiers.len(), 1);
        assert_eq!(tiers[0].min_qty, 20.0);
        assert_eq!(tiers[0].sell_price, 11_200);
    }

    #[test]
    fn enforces_absolute_margin_floor_against_loss_pricing() {
        let rule = mk_rule(
            "low-margin",
            CostingScope::Global,
            None,
            None,
            PricingModel::FixedMarginRp,
            100,
            500,
            500,
        );
        let eval = compute_dynamic_sell_price(100_000, &rule);
        assert!(eval.floor_enforced);
        assert_eq!(eval.sell_price, 105_000);
    }

    #[test]
    fn computes_target_gross_margin_and_rounds_up() {
        let rule = mk_rule(
            "target-gm",
            CostingScope::Global,
            None,
            None,
            PricingModel::TargetGrossMarginPct,
            2000,
            500,
            100,
        );
        let eval = compute_dynamic_sell_price(80_000, &rule);
        assert_eq!(eval.sell_price, 100_000);
        assert_eq!(eval.margin_rp, 20_000);
    }
}
