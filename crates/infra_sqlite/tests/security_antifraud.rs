use core_domain::auth::{EnterpriseModule, EnterpriseRole, JwtAuthority};
use core_domain::costing::{CostingScope, PricingModel};
use core_domain::models::{AuditPort, FraudPolicy, NewAuditRecord};
use infra_sqlite::EnterpriseSqliteAdapter;
use module_finance::FinanceReadOnlyModule;
use module_owner::{OwnerModule, UpsertCostingRuleCommand};
use module_sales::{SalesCheckoutCheckInput, SalesInterceptionDecision, SalesModule};
use module_stock::{ReasonedStockAdjustCommand, StockModule};

#[test]
fn enterprise_4_role_isolation_and_finance_readonly_query_only_pragma() {
    let dir = tempfile::tempdir().unwrap();
    let db = EnterpriseSqliteAdapter::open_file(dir.path().join("ent.db"), None).unwrap();
    let jwt = JwtAuthority::new(b"enterprise-jwt-secret-key".to_vec(), 3600);

    // Authenticate all 4 independent roles
    let kasir = db.authenticate_enterprise_user("kasir", "kasir123").unwrap();
    let stok = db.authenticate_enterprise_user("stok", "stok123").unwrap();
    let fin = db.authenticate_enterprise_user("keuangan", "keuangan123").unwrap();
    let owner = db.authenticate_enterprise_user("owner", "owner123").unwrap();

    let (fin_tok, _) = jwt
        .issue_token(fin.id, fin.username, fin.full_name, fin.store_id.clone(), fin.role, "D1".into(), "127.0.0.1".into())
        .unwrap();

    // Admin Keuangan can ONLY read via FinanceReadOnlySession
    let fin_session = jwt.authorize_finance_readonly(&fin_tok).unwrap();
    assert!(jwt.authorize_sales(&fin_tok).is_err());
    assert!(jwt.authorize_stock(&fin_tok).is_err());
    assert!(jwt.authorize_owner(&fin_tok).is_err());

    let fin_mod = FinanceReadOnlyModule::new(&db, &db);
    let snap = fin_mod.get_financial_snapshot(&fin_session, "2020-01-01", "2030-12-31").unwrap();
    assert_eq!(snap.total_sales, 0);

    // Physical database proof: `ro_conn()` has PRAGMA query_only = ON and REJECTS writes!
    let ro = db.ro_conn().unwrap();
    let write_attempt = ro.execute("DELETE FROM roles", []);
    assert!(write_attempt.is_err());
    assert!(kasir.role == EnterpriseRole::Kasir && stok.role == EnterpriseRole::AdminStok && owner.role == EnterpriseRole::Owner);
}

#[test]
fn immutable_audit_logs_reject_update_delete_and_verify_sha256_hash_chain() {
    let dir = tempfile::tempdir().unwrap();
    let db = EnterpriseSqliteAdapter::open_file(dir.path().join("audit.db"), None).unwrap();
    let jwt = JwtAuthority::new(b"enterprise-jwt-secret-key".to_vec(), 3600);
    let owner = db.authenticate_enterprise_user("owner", "owner123").unwrap();
    let (owner_tok, _) = jwt
        .issue_token(owner.id.clone(), owner.username, owner.full_name, owner.store_id.clone(), owner.role, "D1".into(), "127.0.0.1".into())
        .unwrap();
    let owner_sess = jwt.authorize_owner(&owner_tok).unwrap();

    for i in 1..=3 {
        db.append_chained(NewAuditRecord {
            store_id: owner.store_id.clone(),
            user_id: owner.id.clone(),
            user_role: "OWNER".into(),
            module: EnterpriseModule::Owner,
            action: format!("ACTION_{i}"),
            entity_type: "TEST".into(),
            entity_id: format!("E{i}"),
            reason_code: None,
            old_value: None,
            new_value: Some(serde_json::json!({ "step": i })),
            ip_address: "127.0.0.1".into(),
            device_id: "D1".into(),
        })
        .unwrap();
    }

    // Attempt UPDATE and DELETE directly on SQLite -> MUST be aborted by triggers!
    let conn = db.rw_conn().unwrap();
    let upd = conn.execute("UPDATE audit_logs SET action = 'HACKED' WHERE seq_id = 1", []);
    assert!(upd.is_err());
    assert!(upd.unwrap_err().to_string().contains("SECURITY VIOLATION"));

    let del = conn.execute("DELETE FROM audit_logs WHERE seq_id = 1", []);
    assert!(del.is_err());
    assert!(del.unwrap_err().to_string().contains("SECURITY VIOLATION"));
    drop(conn);

    // Owner SHA-256 Chain Verifier confirms 100% integrity
    let owner_mod = OwnerModule::new(&db, &db);
    let report = owner_mod.verify_audit_integrity(&owner_sess).unwrap();
    assert!(report.is_valid);
    assert_eq!(report.total_records, 3);
}

#[test]
fn antifraud_discount_interception_pin_approval_blind_shift_and_dynamic_costing() {
    let dir = tempfile::tempdir().unwrap();
    let db = EnterpriseSqliteAdapter::open_file(dir.path().join("fraud.db"), None).unwrap();
    let jwt = JwtAuthority::new(b"enterprise-jwt-secret-key".to_vec(), 3600);

    let kasir = db.authenticate_enterprise_user("kasir", "kasir123").unwrap();
    let stok = db.authenticate_enterprise_user("stok", "stok123").unwrap();
    let owner = db.authenticate_enterprise_user("owner", "owner123").unwrap();

    let (k_tok, _) = jwt.issue_token(kasir.id, kasir.username, kasir.full_name, kasir.store_id.clone(), kasir.role, "D1".into(), "127.0.0.1".into()).unwrap();
    let (s_tok, _) = jwt.issue_token(stok.id, stok.username, stok.full_name, stok.store_id.clone(), stok.role, "D1".into(), "127.0.0.1".into()).unwrap();
    let (o_tok, _) = jwt.issue_token(owner.id, owner.username, owner.full_name, owner.store_id.clone(), owner.role, "D1".into(), "127.0.0.1".into()).unwrap();

    let k_sess = jwt.authorize_sales(&k_tok).unwrap();
    let s_sess = jwt.authorize_stock(&s_tok).unwrap();
    let o_sess = jwt.authorize_owner(&o_tok).unwrap();

    // 1. Kasir opens shift (Rp 500,000) and tries 15% manual discount -> INTERCEPTED!
    let sales_mod = SalesModule::new(&db, &db, FraudPolicy::default());
    let shift = sales_mod.open_shift(&k_sess, 500_000).unwrap();

    let decision = sales_mod
        .evaluate_checkout_interception(
            &k_sess,
            SalesCheckoutCheckInput {
                subtotal: 1_000_000,
                manual_discount_amount: 150_000, // 15% > 5% limit!
                checkout_payload_json: "{}".into(),
                reason_note: Some("Diskon kenalan".into()),
            },
        )
        .unwrap();

    let approval_id = match decision {
        SalesInterceptionDecision::HeldForApproval { approval_request, .. } => approval_request.id,
        _ => panic!("Diskon 15% oleh Kasir HARUS ditahan!"),
    };

    // Owner approves via PIN (123456)
    let owner_mod = OwnerModule::new(&db, &db);
    let resolved = owner_mod
        .approve_with_owner_pin(&kasir.store_id, "D1", "127.0.0.1", &approval_id, "123456", "Disetujui Owner")
        .unwrap();
    assert_eq!(resolved.status, "APPROVED");

    // 2. Blind Shift Closing with physical cash SHORTAGE (-100,000) triggers CRITICAL anomaly!
    let closed = sales_mod.blind_close_shift(&k_sess, &shift.id, 400_000, "Tutup shift malam").unwrap();
    assert_eq!(closed.discrepancy_status, "SHORTAGE");
    assert_eq!(closed.discrepancy_amount, Some(-100_000));

    let anomalies = owner_mod.list_anomalies(&o_sess, Some("OPEN")).unwrap();
    assert!(anomalies.iter().any(|a| a.rule_code == "CASH_DRAWER_SHORTAGE"));

    // 3. Stock Adjustment requires valid reason_code & triggers Dynamic Costing Engine
    let conn = db.rw_conn().unwrap();
    conn.execute(
        "INSERT INTO users (id, store_id, username, full_name, role, password_hash, updated_hlc, created_at, updated_at)
         VALUES ('u_legacy', ?1, 'legacy', 'Legacy', 'OWNER', 'x', '0', '2026-12-02', '2026-12-02')",
        [&kasir.store_id],
    ).unwrap();
    conn.execute(
        "INSERT INTO products (id, store_id, name, unit, track_stock, stock_qty, cost_price, sell_price, updated_hlc, created_at, updated_at)
         VALUES ('p_test', ?1, 'Gelas Test', 'bks', 1, 10, 10000, 11000, '0', '2026-12-02', '2026-12-02')",
        [&kasir.store_id],
    ).unwrap();
    drop(conn);

    let stock_mod = StockModule::new(&db, &db);
    // Invalid reason code rejected
    assert!(stock_mod.adjust_stock_with_reason(&s_sess, ReasonedStockAdjustCommand {
        product_id: "p_test".into(),
        movement_type: "WASTE".into(),
        quantity: 2.0,
        reason_code: "INVALID_CODE".into(),
        note: "Rusak".into(),
    }).is_err());

    // Valid reason code accepted and logged in SHA-256 chain
    let receipt = stock_mod.adjust_stock_with_reason(&s_sess, ReasonedStockAdjustCommand {
        product_id: "p_test".into(),
        movement_type: "WASTE".into(),
        quantity: 2.0,
        reason_code: "DAMAGED".into(),
        note: "Pecah saat bongkar muat".into(),
    }).unwrap();
    assert_eq!(receipt.new_stock, 8.0);

    // Admin Gudang (ADMIN_STOK) MUST be blocked from setting cost/sell price!
    assert!(stock_mod.apply_dynamic_costing_for_product(&s_sess, "p_test", None, "bks", 10_000).is_err());

    // Owner updates Costing Rule & runs Bulk Reprice -> p_test (unit 'bks', cost 10,000) becomes 12,500!
    owner_mod.upsert_costing_rule(&o_sess, UpsertCostingRuleCommand {
        id: None,
        name: "Markup Khusus Bks 25%".into(),
        scope_type: CostingScope::Unit,
        category_id: None,
        unit_name: Some("bks".into()),
        product_id: None,
        variant_name: None,
        min_qty: Some(1.0),
        pricing_model: PricingModel::PercentageMarkup,
        value_num: 2500,
        min_margin_floor_bps: 500,
        rounding_step_rp: 100,
        priority: 200,
        is_active: true,
    }).unwrap();
    let reprice = owner_mod.bulk_reprice_catalog(&o_sess).unwrap();
    assert_eq!(reprice.repriced_count, 1);

    // Entire Audit Chain remains 100% cryptographically valid!
    let verify = owner_mod.verify_audit_integrity(&o_sess).unwrap();
    assert!(verify.is_valid);
    assert!(verify.total_records >= 5);
}
