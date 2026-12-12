use pos_core::models::{StockMovementType, TransactionStatus};
use pos_db::catalog::{ProductQuery, StockAdjustInput};
use pos_db::transactions::{CheckoutItemRequest, CheckoutRequest};
use pos_db::Database;

#[test]
fn rbac_strips_cost_and_profit_for_kasir_at_db_boundary() {
    let db = Database::open_in_memory().expect("open in-memory db");

    let (_owner_user, owner_ctx) = db.login_with_password("owner", "owner123").expect("owner login");
    let (_kasir_user, kasir_ctx) = db.login_with_password("kasir", "kasir123").expect("kasir login");

    // Owner sees profit & cost_price
    let owner_dash = db.get_dashboard_summary(&owner_ctx).unwrap();
    assert!(owner_dash.today_profit.is_some());

    let owner_prods = db.list_products(&owner_ctx, &ProductQuery::default()).unwrap();
    assert!(!owner_prods.is_empty());
    assert!(owner_prods[0].cost_price.is_some());

    // Kasir NEVER receives profit or cost_price
    let kasir_dash = db.get_dashboard_summary(&kasir_ctx).unwrap();
    assert!(kasir_dash.today_profit.is_none());

    let kasir_prods = db.list_products(&kasir_ctx, &ProductQuery::default()).unwrap();
    assert!(kasir_prods.iter().all(|p| p.cost_price.is_none()));

    // Kasir is blocked from Owner-only deletion & reports
    assert!(db.delete_transaction(&kasir_ctx, "01JPOSTX000000000000002187").is_err());
    assert!(db.get_reports_bundle(&kasir_ctx, "2020-01-01", "2030-12-31").is_err());
}

#[test]
fn atomic_offline_checkout_applies_wholesale_deducts_stock_and_enqueues_outbox() {
    let db = Database::open_in_memory().unwrap();
    let (_, kasir_ctx) = db.login_with_password("kasir", "kasir123").unwrap();
    let (_, owner_ctx) = db.login_with_password("owner", "owner123").unwrap();

    // Product 0008 (Gelas 18 Slim Atlas): stock=640, sell=9500, wholesale >= 20 -> 8800
    let tx = db
        .create_transaction(
            &kasir_ctx,
            CheckoutRequest {
                customer_id: None,
                shift_id: None,
                items: vec![CheckoutItemRequest {
                    product_id: "01JPOSPROD0000000000000008".into(),
                    variant_id: None,
                    qty: 25.0,
                    line_discount: None,
                }],
                order_discount: None,
                payment_method_id: "01JPOSPMETHODCASH000000001".into(),
                paid_amount: 250_000,
                payment_reference: None,
                payments: None,
                discount_override_pin: None,
                discount_approval_id: None,
            },
        )
        .unwrap();

    assert_eq!(tx.status, TransactionStatus::Completed);
    assert_eq!(tx.total_amount, 220_000); // 25 * 8800 (wholesale tier applied!)
    assert_eq!(tx.change_amount, 30_000);
    assert!(tx.items[0].is_wholesale);
    assert!(tx.profit.is_none()); // Stripped for Kasir!

    // Stock deducted atomically (640 - 25 = 615)
    let prods = db.list_products(&owner_ctx, &ProductQuery {
        search: Some("Gelas 18 Slim Atlas".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(prods[0].stock_qty, 615.0);

    // Outbox event enqueued in same commit
    let outbox = db.fetch_pending_outbox(10).unwrap();
    assert_eq!(outbox.len(), 1);
    assert_eq!(outbox[0].event_type, "TX_CREATED");

    // Cancel with Owner PIN override restores stock back to 640
    let cancelled = db
        .cancel_transaction(&kasir_ctx, &tx.id, "Salah input", Some("123456"))
        .unwrap();
    assert_eq!(cancelled.status, TransactionStatus::Cancelled);

    let prods_after = db.list_products(&owner_ctx, &ProductQuery {
        search: Some("Gelas 18 Slim Atlas".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(prods_after[0].stock_qty, 640.0);
}

#[test]
fn stock_adjustments_excel_export_and_online_backup_work() {
    let db = Database::open_in_memory().unwrap();
    let (_, owner_ctx) = db.login_with_password("owner", "owner123").unwrap();

    let mov = db
        .adjust_stock(
            &owner_ctx,
            StockAdjustInput {
                product_id: "01JPOSPROD0000000000000007".into(),
                variant_id: None,
                movement_type: StockMovementType::Restock,
                quantity: 10.0,
                note: "Masuk dari supplier".into(),
            },
        )
        .unwrap();
    assert_eq!(mov.stock_after, 11.0);

    let dir = tempfile::tempdir().unwrap();
    let xlsx_path = dir.path().join("transaksi.xlsx");
    let count = db.export_transactions_xlsx(&owner_ctx, &xlsx_path).unwrap();
    assert!(count >= 2);
    assert!(xlsx_path.exists());

    let bak_path = dir.path().join("backup.db");
    db.backup_to_file(&owner_ctx, &bak_path).unwrap();
    assert!(bak_path.exists());
}

#[test]
fn production_hardening_shift_split_pay_discount_cap_tax_and_reset() {
    use pos_db::tax::TaxProfileRecord;
    use pos_db::transactions::CheckoutPaymentLeg;

    let db = Database::open_in_memory().unwrap();
    let (_, kasir_ctx) = db.login_with_password("kasir", "kasir123").unwrap();
    let (_, owner_ctx) = db.login_with_password("owner", "owner123").unwrap();

    // 1. Open shift & verify mirrored shift_id never causes FK constraint error on checkout
    let shift = db.open_shift(&kasir_ctx, 200_000, "Shift pagi").unwrap();

    // 2. Kasir >5% discount must be rejected in Rust without Owner PIN
    let blocked = db.create_transaction(
        &kasir_ctx,
        CheckoutRequest {
            customer_id: None,
            shift_id: Some(shift.id.clone()),
            items: vec![CheckoutItemRequest {
                product_id: "01JPOSPROD0000000000000008".into(),
                variant_id: None,
                qty: 2.0,
                line_discount: None,
            }],
            order_discount: Some(5_000), // > 5% of 19,000
            payment_method_id: "01JPOSPMETHODCASH000000001".into(),
            paid_amount: 14_000,
            payment_reference: None,
            payments: None,
            discount_override_pin: None,
            discount_approval_id: None,
        },
    );
    assert!(blocked.is_err(), "Kasir >5% discount must be blocked without Owner PIN");

    // 3. Atomic split payment + duplicate line items deduct stock cumulatively (640 - 3 - 2 = 635)
    let split_tx = db
        .create_transaction(
            &kasir_ctx,
            CheckoutRequest {
                customer_id: None,
                shift_id: Some(shift.id.clone()),
                items: vec![
                    CheckoutItemRequest {
                        product_id: "01JPOSPROD0000000000000008".into(),
                        variant_id: None,
                        qty: 3.0,
                        line_discount: None,
                    },
                    CheckoutItemRequest {
                        product_id: "01JPOSPROD0000000000000008".into(),
                        variant_id: None,
                        qty: 2.0,
                        line_discount: None,
                    },
                ],
                order_discount: None,
                payment_method_id: "01JPOSPMETHODCASH000000001".into(),
                paid_amount: 47_500,
                payment_reference: None,
                payments: Some(vec![
                    CheckoutPaymentLeg {
                        payment_method_id: "01JPOSPMETHODCASH000000001".into(),
                        amount: 20_000,
                        reference_no: None,
                    },
                    CheckoutPaymentLeg {
                        payment_method_id: "01JPOSPMETHODQRIS000000002".into(),
                        amount: 27_500,
                        reference_no: Some("QR-01".into()),
                    },
                ]),
                discount_override_pin: None,
                discount_approval_id: None,
            },
        )
        .unwrap();
    assert_eq!(split_tx.status, TransactionStatus::Completed);
    assert_eq!(split_tx.payments.len(), 2);

    let prod_after = db
        .list_products(
            &owner_ctx,
            &ProductQuery {
                search: Some("Gelas 18 Slim Atlas".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(prod_after[0].stock_qty, 635.0);

    // 4. Cannot add partial payment to COMPLETED or CANCELLED transaction
    assert!(
        db.add_partial_payment(&kasir_ctx, &split_tx.id, "01JPOSPMETHODCASH000000001", 1000, "")
            .is_err()
    );
    db.cancel_transaction(&owner_ctx, &split_tx.id, "Test void", None)
        .unwrap();
    assert!(
        db.add_partial_payment(&kasir_ctx, &split_tx.id, "01JPOSPMETHODCASH000000001", 1000, "")
            .is_err()
    );

    // 5. Tax SQLite persistence survives snapshot reload
    db.upsert_tax_profile(
        &owner_ctx,
        TaxProfileRecord {
            store_id: owner_ctx.store_id.clone(),
            tax_scheme: "UMKM_OP".into(),
            npwp: "1234567890123456".into(),
            nitku: "0001".into(),
            taxpayer_name: "Toko Plastik Arisca".into(),
            is_pkp: false,
            umkm_start_year: 2024,
            use_pmk131_dpp: true,
            updated_at: String::new(),
        },
    )
    .unwrap();
    let snap = db.get_tax_snapshot(&owner_ctx).unwrap();
    assert_eq!(snap.profile.npwp, "1234567890123456");

    // 6. Go-Live Reset Demo Data rejects wrong password & clears demo data on correct Owner password
    assert!(db.reset_demo_data(&owner_ctx, "wrongpass").is_err());
    db.reset_demo_data(&owner_ctx, "owner123").unwrap();
    let remaining_prods = db.list_products(&owner_ctx, &ProductQuery::default()).unwrap();
    assert!(remaining_prods.is_empty());
}

#[test]
fn dev_account_and_log_center_diagnostics_isolation_and_health_check() {
    use pos_core::DomainError;
    use pos_core::models::{DiagnosticLogInput, DiagnosticLogQuery};
    use pos_core::rbac::Role;

    let db = Database::open_in_memory().unwrap();

    // 1. DEV account exists & can log in by password and PIN
    let (_, dev_ctx) = db.login_with_password("dev", "dev12345").unwrap();
    assert_eq!(dev_ctx.role, Role::Dev);
    let (_, dev_pin_ctx) = db.login_with_pin("999999").unwrap();
    assert_eq!(dev_pin_ctx.role, Role::Dev);

    let (_, owner_ctx) = db.login_with_password("owner", "owner123").unwrap();
    let (_, kasir_ctx) = db.login_with_password("kasir", "kasir123").unwrap();

    // 2. list_users hides DEV from OWNER, but DEV can see it
    let owner_visible_users = db.list_users(&owner_ctx).unwrap();
    assert!(owner_visible_users.iter().all(|u| u.role != Role::Dev && u.username != "dev"));
    let dev_visible_users = db.list_users(&dev_ctx).unwrap();
    assert!(dev_visible_users.iter().any(|u| u.role == Role::Dev && u.username == "dev"));

    // 3. ViewDiagnostics forbids OWNER and KASIR
    assert!(matches!(
        db.list_diagnostic_logs(&owner_ctx, DiagnosticLogQuery::default()),
        Err(DomainError::Forbidden(_))
    ));
    assert!(matches!(
        db.list_diagnostic_logs(&kasir_ctx, DiagnosticLogQuery::default()),
        Err(DomainError::Forbidden(_))
    ));
    assert!(matches!(
        db.get_diagnostic_summary(&owner_ctx),
        Err(DomainError::Forbidden(_))
    ));
    assert!(matches!(
        db.clear_diagnostic_logs(&owner_ctx),
        Err(DomainError::Forbidden(_))
    ));
    assert!(matches!(
        db.run_backend_health_check(&owner_ctx),
        Err(DomainError::Forbidden(_))
    ));

    // 4. Append, query, filter, summarize, and clear diagnostic logs
    let entries = vec![
        DiagnosticLogInput {
            id: None,
            trace_id: "trace-1".into(),
            timestamp: Some("2026-12-12T10:00:00Z".into()),
            level: "INFO".into(),
            layer: "IPC_CORE".into(),
            action_name: "create_transaction".into(),
            ui_route: "/pos".into(),
            user_id: Some(kasir_ctx.user_id.clone()),
            user_role: Some("KASIR".into()),
            duration_ms: 42,
            status_code: "OK".into(),
            request_json: "{}".into(),
            response_json: "{}".into(),
            anomaly_detail: None,
        },
        DiagnosticLogInput {
            id: None,
            trace_id: "trace-2".into(),
            timestamp: Some("2026-12-12T10:01:00Z".into()),
            level: "ERROR".into(),
            layer: "SYNC_WORKER".into(),
            action_name: "SYNC_PUSH_HTTP_ERROR".into(),
            ui_route: "/sync".into(),
            user_id: None,
            user_role: None,
            duration_ms: 850,
            status_code: "HTTP_500".into(),
            request_json: "{}".into(),
            response_json: "{}".into(),
            anomaly_detail: Some("Server sync push returned HTTP 500".into()),
        },
        DiagnosticLogInput {
            id: None,
            trace_id: "trace-3".into(),
            timestamp: Some("2026-12-12T10:02:00Z".into()),
            level: "MISMATCH".into(),
            layer: "WEB_OFFLINE".into(),
            action_name: "FALLBACK_LOCAL".into(),
            ui_route: "/stock".into(),
            user_id: Some(owner_ctx.user_id.clone()),
            user_role: Some("OWNER".into()),
            duration_ms: 120,
            status_code: "FALLBACK_LOCAL".into(),
            request_json: "{}".into(),
            response_json: "{}".into(),
            anomaly_detail: Some("IPC fallback triggered".into()),
        },
    ];
    let inserted = db.append_diagnostic_logs(&dev_ctx.store_id, &entries).unwrap();
    assert_eq!(inserted, 3);

    let all_logs = db
        .list_diagnostic_logs(&dev_ctx, DiagnosticLogQuery::default())
        .unwrap();
    assert_eq!(all_logs.len(), 3);

    let only_anomalies = db
        .list_diagnostic_logs(
            &dev_ctx,
            DiagnosticLogQuery {
                only_anomalies: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(only_anomalies.len(), 2);

    let only_slow = db
        .list_diagnostic_logs(
            &dev_ctx,
            DiagnosticLogQuery {
                only_slow: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(only_slow.len(), 1);
    assert_eq!(only_slow[0].trace_id, "trace-2");

    let search_sync = db
        .list_diagnostic_logs(
            &dev_ctx,
            DiagnosticLogQuery {
                layer: Some("SYNC_WORKER".into()),
                search: Some("HTTP 500".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(search_sync.len(), 1);

    let summary = db.get_diagnostic_summary(&dev_ctx).unwrap();
    assert_eq!(summary.total_logs, 3);
    assert_eq!(summary.error_count, 1);
    assert_eq!(summary.mismatch_count, 1);
    assert_eq!(summary.fallback_count, 1);
    assert_eq!(summary.slow_op_count, 1);

    db.clear_diagnostic_logs(&dev_ctx).unwrap();
    let after_clear = db
        .list_diagnostic_logs(&dev_ctx, DiagnosticLogQuery::default())
        .unwrap();
    assert_eq!(after_clear.len(), 1);
    assert_eq!(after_clear[0].action_name, "DIAGNOSTIC_LOGS_CLEARED");

    // 5. Health check catches an injected variant stock mismatch
    {
        let conn = db.conn().unwrap();
        conn.execute(
            "INSERT INTO products (id, store_id, name, unit, has_variants, track_stock, stock_qty, min_stock_alert, cost_price, sell_price, is_favorite, updated_hlc, created_at, updated_at)
             VALUES ('01JPOSVARPROD000000000001', ?1, 'Produk Varian Mismatch', 'pcs', 1, 1, 99.0, 5, 1000, 2000, 0, '0', '2026-12-12T10:00:00Z', '2026-12-12T10:00:00Z')",
            rusqlite::params![dev_ctx.store_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO product_variants (id, product_id, variant_name, unit, stock_qty, cost_price, sell_price, updated_hlc, created_at, updated_at)
             VALUES ('01JPOSVARITEM000000000001', '01JPOSVARPROD000000000001', 'Merah', 'pcs', 10.0, 1000, 2000, '0', '2026-12-12T10:00:00Z', '2026-12-12T10:00:00Z')",
            [],
        )
        .unwrap();
    }

    let health = db.run_backend_health_check(&dev_ctx).unwrap();
    assert!(!health.all_passed);
    assert_eq!(health.items.len(), 8);
    let variant_check = health
        .items
        .iter()
        .find(|i| i.code == "variant_stock_parity")
        .unwrap();
    assert!(!variant_check.passed);
    assert_eq!(variant_check.severity, "CRITICAL");
}
