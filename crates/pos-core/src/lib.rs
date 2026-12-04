pub mod error;
pub mod escpos;
pub mod hlc;
pub mod models;
pub mod pricing;
pub mod rbac;

pub use error::{DomainError, DomainResult};

#[cfg(target_arch = "wasm32")]
mod wasm_api {
    use super::*;
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    pub fn wasm_new_ulid() -> String {
        hlc::new_ulid()
    }

    #[wasm_bindgen]
    pub fn wasm_next_hlc(device_id: &str) -> String {
        hlc::next_hlc(device_id)
    }

    #[wasm_bindgen]
    pub fn wasm_calculate_cart_json(
        inputs_json: &str,
        order_discount: i64,
        tax_rate_bps: i64,
        paid_amount: i64,
    ) -> Result<String, JsValue> {
        let inputs: Vec<pricing::CartItemInput> = serde_json::from_str(inputs_json)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let calc = pricing::calculate_cart(&inputs, order_discount, tax_rate_bps, paid_amount);
        serde_json::to_string(&calc).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn wasm_has_permission(role_str: &str, permission_key: &str) -> bool {
        let Ok(role) = rbac::Role::from_str_checked(role_str) else {
            return false;
        };
        let perm = match permission_key {
            "view_profit" => rbac::Permission::ViewProfit,
            "view_cost_price" => rbac::Permission::ViewCostPrice,
            "checkout" => rbac::Permission::Checkout,
            "manage_products" => rbac::Permission::ManageProducts,
            "delete_products" => rbac::Permission::DeleteProducts,
            "manage_stock" => rbac::Permission::ManageStock,
            "manage_wholesale" => rbac::Permission::ManageWholesale,
            "void_transaction" => rbac::Permission::VoidTransaction,
            "delete_transaction" => rbac::Permission::DeleteTransaction,
            "manage_customers" => rbac::Permission::ManageCustomers,
            "delete_customers" => rbac::Permission::DeleteCustomers,
            "manage_expenses" => rbac::Permission::ManageExpenses,
            "view_reports" => rbac::Permission::ViewReports,
            "export_excel" => rbac::Permission::ExportExcel,
            "print_shipping_label" => rbac::Permission::PrintShippingLabel,
            "manage_users" => rbac::Permission::ManageUsers,
            "manage_settings" => rbac::Permission::ManageSettings,
            "backup_restore" => rbac::Permission::BackupRestore,
            _ => return false,
        };
        rbac::has_permission(role, None, perm)
    }
}
