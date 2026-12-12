use crate::error::{DomainError, DomainResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Role {
    Owner,
    Manager,
    Kasir,
    AdminStok,
    AdminKeuangan,
    Dev,
}

impl Role {
    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Owner => "OWNER",
            Role::Manager => "MANAGER",
            Role::Kasir => "KASIR",
            Role::AdminStok => "ADMIN_STOK",
            Role::AdminKeuangan => "ADMIN_KEUANGAN",
            Role::Dev => "DEV",
        }
    }

    pub fn from_str_checked(s: &str) -> DomainResult<Self> {
        match s.to_uppercase().as_str() {
            "OWNER" => Ok(Role::Owner),
            "MANAGER" => Ok(Role::Manager),
            "KASIR" => Ok(Role::Kasir),
            "ADMIN_STOK" => Ok(Role::AdminStok),
            "ADMIN_KEUANGAN" => Ok(Role::AdminKeuangan),
            "DEV" => Ok(Role::Dev),
            other => Err(DomainError::Validation(format!("Role tidak valid: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    ViewDashboardAll,
    ViewProfit,
    ViewCostPrice,
    Checkout,
    ManageProducts,
    DeleteProducts,
    ManageStock,
    ManageWholesale,
    VoidTransaction,
    DeleteTransaction,
    ManageCustomers,
    DeleteCustomers,
    ManageExpenses,
    ViewReports,
    ExportExcel,
    PrintShippingLabel,
    ManageUsers,
    ManageSettings,
    BackupRestore,
    ViewDiagnostics,
}

impl Permission {
    pub fn key(&self) -> &'static str {
        match self {
            Permission::ViewDashboardAll => "view_dashboard_all",
            Permission::ViewProfit => "view_profit",
            Permission::ViewCostPrice => "view_cost_price",
            Permission::Checkout => "checkout",
            Permission::ManageProducts => "manage_products",
            Permission::DeleteProducts => "delete_products",
            Permission::ManageStock => "manage_stock",
            Permission::ManageWholesale => "manage_wholesale",
            Permission::VoidTransaction => "void_transaction",
            Permission::DeleteTransaction => "delete_transaction",
            Permission::ManageCustomers => "manage_customers",
            Permission::DeleteCustomers => "delete_customers",
            Permission::ManageExpenses => "manage_expenses",
            Permission::ViewReports => "view_reports",
            Permission::ExportExcel => "export_excel",
            Permission::PrintShippingLabel => "print_shipping_label",
            Permission::ManageUsers => "manage_users",
            Permission::ManageSettings => "manage_settings",
            Permission::BackupRestore => "backup_restore",
            Permission::ViewDiagnostics => "view_diagnostics",
        }
    }
}

/// Evaluates whether a role (plus optional per-user overrides) grants the permission.
/// Security invariant: `KASIR` can NEVER be granted `ViewProfit`, `ViewCostPrice`,
/// `DeleteTransaction`, `ManageUsers`, or `BackupRestore` even if overrides are malformed.
pub fn has_permission(
    role: Role,
    overrides: Option<&HashMap<String, bool>>,
    perm: Permission,
) -> bool {
    if perm == Permission::ViewDiagnostics {
        return role == Role::Dev;
    }
    if role == Role::Dev || role == Role::Owner {
        return true;
    }

    // Hard security ceiling for KASIR
    if role == Role::Kasir {
        if matches!(
            perm,
            Permission::ViewProfit
                | Permission::ViewCostPrice
                | Permission::DeleteTransaction
                | Permission::DeleteProducts
                | Permission::ManageUsers
                | Permission::BackupRestore
        ) {
            return false;
        }
    }

    // Hard security ceiling for ADMIN_STOK (no profit, cost price, checkout, or admin ops)
    if role == Role::AdminStok {
        if matches!(
            perm,
            Permission::ViewDashboardAll
                | Permission::ViewProfit
                | Permission::ViewCostPrice
                | Permission::Checkout
                | Permission::DeleteTransaction
                | Permission::VoidTransaction
                | Permission::ViewReports
                | Permission::ExportExcel
                | Permission::ManageUsers
                | Permission::ManageSettings
                | Permission::BackupRestore
        ) {
            return false;
        }
    }

    // Hard security ceiling for ADMIN_KEUANGAN (strictly read-only financial reporting)
    if role == Role::AdminKeuangan {
        if !matches!(
            perm,
            Permission::ViewDashboardAll
                | Permission::ViewProfit
                | Permission::ViewCostPrice
                | Permission::ViewReports
                | Permission::ExportExcel
        ) {
            return false;
        }
    }

    if let Some(map) = overrides {
        if let Some(&allowed) = map.get(perm.key()) {
            return allowed;
        }
    }

    match role {
        Role::Dev | Role::Owner => true,
        Role::Manager => matches!(
            perm,
            Permission::ViewDashboardAll
                | Permission::Checkout
                | Permission::ManageProducts
                | Permission::ManageStock
                | Permission::ManageWholesale
                | Permission::VoidTransaction
                | Permission::ManageCustomers
                | Permission::DeleteCustomers
                | Permission::ManageExpenses
                | Permission::ViewReports
                | Permission::PrintShippingLabel
        ),
        Role::Kasir => matches!(
            perm,
            Permission::Checkout | Permission::ManageCustomers | Permission::PrintShippingLabel
        ),
        Role::AdminStok => matches!(
            perm,
            Permission::ManageProducts | Permission::ManageStock
        ),
        Role::AdminKeuangan => matches!(
            perm,
            Permission::ViewDashboardAll
                | Permission::ViewProfit
                | Permission::ViewCostPrice
                | Permission::ViewReports
                | Permission::ExportExcel
        ),
    }
}

pub fn require_permission(
    role: Role,
    overrides: Option<&HashMap<String, bool>>,
    perm: Permission,
) -> DomainResult<()> {
    if has_permission(role, overrides, perm) {
        Ok(())
    } else {
        Err(DomainError::Forbidden(perm.key().to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_has_full_access() {
        assert!(has_permission(Role::Owner, None, Permission::ViewProfit));
        assert!(has_permission(Role::Owner, None, Permission::BackupRestore));
        assert!(has_permission(
            Role::Owner,
            None,
            Permission::DeleteTransaction
        ));
    }

    #[test]
    fn kasir_cannot_access_profit_or_delete_tx_even_with_override() {
        let mut malicious = HashMap::new();
        malicious.insert("view_profit".to_string(), true);
        malicious.insert("delete_transaction".to_string(), true);

        assert!(!has_permission(
            Role::Kasir,
            Some(&malicious),
            Permission::ViewProfit
        ));
        assert!(!has_permission(
            Role::Kasir,
            Some(&malicious),
            Permission::DeleteTransaction
        ));
        assert!(has_permission(Role::Kasir, None, Permission::Checkout));
    }

    #[test]
    fn kasir_can_be_granted_operational_stock_restock_override() {
        let mut overrides = HashMap::new();
        overrides.insert("manage_stock".to_string(), true);
        assert!(has_permission(
            Role::Kasir,
            Some(&overrides),
            Permission::ManageStock
        ));
    }

    #[test]
    fn admin_stok_and_admin_keuangan_strict_boundaries() {
        assert_eq!(Role::from_str_checked("ADMIN_STOK").unwrap(), Role::AdminStok);
        assert_eq!(Role::from_str_checked("ADMIN_KEUANGAN").unwrap(), Role::AdminKeuangan);

        assert!(has_permission(Role::AdminStok, None, Permission::ManageProducts));
        assert!(has_permission(Role::AdminStok, None, Permission::ManageStock));
        assert!(!has_permission(Role::AdminStok, None, Permission::ViewCostPrice));
        assert!(!has_permission(Role::AdminStok, None, Permission::ViewProfit));
        assert!(!has_permission(Role::AdminStok, None, Permission::Checkout));

        assert!(has_permission(Role::AdminKeuangan, None, Permission::ViewReports));
        assert!(has_permission(Role::AdminKeuangan, None, Permission::ViewProfit));
        assert!(has_permission(Role::AdminKeuangan, None, Permission::ExportExcel));
        assert!(!has_permission(Role::AdminKeuangan, None, Permission::Checkout));
        assert!(!has_permission(Role::AdminKeuangan, None, Permission::ManageProducts));
    }

    #[test]
    fn view_diagnostics_is_exclusive_to_dev_role() {
        assert_eq!(Role::from_str_checked("DEV").unwrap(), Role::Dev);
        assert_eq!(Role::Dev.as_str(), "DEV");
        assert_eq!(Permission::ViewDiagnostics.key(), "view_diagnostics");

        assert!(has_permission(Role::Dev, None, Permission::ViewDiagnostics));
        assert!(has_permission(Role::Dev, None, Permission::ViewProfit));
        assert!(!has_permission(Role::Owner, None, Permission::ViewDiagnostics));
        assert!(!has_permission(Role::Kasir, None, Permission::ViewDiagnostics));
        assert!(!has_permission(Role::AdminStok, None, Permission::ViewDiagnostics));
        assert!(!has_permission(Role::AdminKeuangan, None, Permission::ViewDiagnostics));

        let mut override_diag = HashMap::new();
        override_diag.insert("view_diagnostics".to_string(), true);
        assert!(!has_permission(
            Role::Kasir,
            Some(&override_diag),
            Permission::ViewDiagnostics
        ));
    }
}
