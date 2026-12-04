use crate::{AuthContext, Database, map_db_err, outbox};
use pos_core::hlc::{new_ulid, next_hlc, now_iso};
use pos_core::models::{
    Category, Product, ProductVariant, StockMovement, StockMovementType, WholesaleTier,
};
use pos_core::rbac::{Permission, has_permission, require_permission};
use pos_core::{DomainError, DomainResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProductQuery {
    pub search: Option<String>,
    pub category_id: Option<String>,
    pub favorites_only: Option<bool>,
    pub tracked_stock_only: Option<bool>,
    pub wholesale_filter: Option<String>, // "all" | "has_tiers" | "no_tiers"
    pub sort_by: Option<String>,          // "name_asc" | "name_desc" | "stock_asc" | "stock_desc"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VariantInput {
    pub id: Option<String>,
    pub variant_name: String,
    pub barcode: Option<String>,
    pub unit: String,
    pub stock_qty: f64,
    pub cost_price: i64,
    pub sell_price: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WholesaleTierInput {
    pub min_qty: f64,
    pub wholesale_price: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertProductInput {
    pub id: Option<String>,
    pub category_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub sku_code: Option<String>,
    pub barcode: Option<String>,
    pub barcode_type: Option<String>,
    pub photo_path: Option<String>,
    pub unit: String,
    pub has_variants: bool,
    pub track_stock: bool,
    pub stock_qty: f64,
    pub min_stock_alert: Option<f64>,
    pub cost_price: i64,
    pub sell_price: i64,
    pub is_favorite: Option<bool>,
    pub variants: Option<Vec<VariantInput>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockAdjustInput {
    pub product_id: String,
    pub variant_id: Option<String>,
    pub movement_type: StockMovementType,
    pub quantity: f64, // For RESTOCK/WASTE: positive magnitude; For REVISION: new absolute stock qty
    pub note: String,
}

impl Database {
    // ── CATEGORIES ──────────────────────────────────────────────────────────
    pub fn list_categories(&self, ctx: &AuthContext, search: Option<&str>) -> DomainResult<Vec<Category>> {
        let conn = self.conn()?;
        let like = format!("%{}%", search.unwrap_or("").trim());
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.store_id, c.name, c.initial_code, c.updated_hlc,
                        (SELECT COUNT(1) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL) AS prod_cnt
                 FROM categories c
                 WHERE c.store_id = ?1 AND c.deleted_at IS NULL AND c.name LIKE ?2
                 ORDER BY LOWER(c.name) ASC",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map(params![ctx.store_id, like], |r| {
                Ok(Category {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    name: r.get(2)?,
                    initial_code: r.get(3)?,
                    updated_hlc: r.get(4)?,
                    product_count: r.get(5)?,
                })
            })
            .map_err(map_db_err)?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(map_db_err)?);
        }
        Ok(list)
    }

    pub fn create_category(&self, ctx: &AuthContext, name: &str) -> DomainResult<Category> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageProducts)?;
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(DomainError::Validation("Nama kategori tidak boleh kosong".into()));
        }
        let initial_code: String = trimmed
            .chars()
            .filter(|c| c.is_alphanumeric())
            .take(2)
            .collect::<String>()
            .to_uppercase();
        let initial = if initial_code.is_empty() { "KT".into() } else { initial_code };

        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let id = new_ulid();
        let hlc = next_hlc(&ctx.device_id);
        let now = now_iso();

        tx.execute(
            "INSERT INTO categories (id, store_id, name, initial_code, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![id, ctx.store_id, trimmed, initial, hlc, now],
        )
        .map_err(map_db_err)?;

        let cat = Category {
            id: id.clone(),
            store_id: ctx.store_id.clone(),
            name: trimmed.to_string(),
            initial_code: initial,
            product_count: 0,
            updated_hlc: hlc,
        };
        outbox::enqueue_event(&tx, &ctx.device_id, "CATEGORY", &id, "CATEGORY_CREATED", &cat)?;
        tx.commit().map_err(map_db_err)?;
        Ok(cat)
    }

    pub fn rename_category(
        &self,
        ctx: &AuthContext,
        category_id: &str,
        name: &str,
    ) -> DomainResult<Category> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageProducts)?;
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(DomainError::Validation("Nama kategori tidak boleh kosong".into()));
        }
        let initial_code: String = trimmed
            .chars()
            .filter(|c| c.is_alphanumeric())
            .take(2)
            .collect::<String>()
            .to_uppercase();
        let initial = if initial_code.is_empty() { "KT".into() } else { initial_code };

        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);

        let updated = tx
            .execute(
                "UPDATE categories SET name = ?1, initial_code = ?2, updated_hlc = ?3, updated_at = ?4
                 WHERE id = ?5 AND store_id = ?6 AND deleted_at IS NULL",
                params![trimmed, initial, hlc, now, category_id, ctx.store_id],
            )
            .map_err(map_db_err)?;
        if updated == 0 {
            return Err(DomainError::NotFound(format!("Kategori {category_id}")));
        }

        let prod_count: i64 = tx
            .query_row(
                "SELECT COUNT(1) FROM products WHERE category_id = ?1 AND deleted_at IS NULL",
                params![category_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let cat = Category {
            id: category_id.to_string(),
            store_id: ctx.store_id.clone(),
            name: trimmed.to_string(),
            initial_code: initial,
            product_count: prod_count,
            updated_hlc: hlc,
        };
        outbox::enqueue_event(&tx, &ctx.device_id, "CATEGORY", category_id, "CATEGORY_UPDATED", &cat)?;
        tx.commit().map_err(map_db_err)?;
        Ok(cat)
    }

    pub fn delete_category(&self, ctx: &AuthContext, category_id: &str) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::DeleteProducts)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);

        tx.execute(
            "UPDATE categories SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3 AND store_id = ?4",
            params![now, hlc, category_id, ctx.store_id],
        )
        .map_err(map_db_err)?;

        outbox::enqueue_event(
            &tx,
            &ctx.device_id,
            "CATEGORY",
            category_id,
            "CATEGORY_DELETED",
            &serde_json::json!({ "id": category_id }),
        )?;
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    // ── PRODUCTS ────────────────────────────────────────────────────────────
    pub fn list_products(&self, ctx: &AuthContext, query: &ProductQuery) -> DomainResult<Vec<Product>> {
        let can_view_cost = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewCostPrice);
        let conn = self.conn()?;

        let order_clause = match query.sort_by.as_deref() {
            Some("name_desc") => "LOWER(p.name) DESC",
            Some("stock_asc") => "p.stock_qty ASC, LOWER(p.name) ASC",
            Some("stock_desc") => "p.stock_qty DESC, LOWER(p.name) ASC",
            _ => "LOWER(p.name) ASC",
        };

        let search_like = query
            .search
            .as_deref()
            .map(|s| format!("%{}%", s.trim()))
            .unwrap_or_else(|| "%".to_string());

        let sql = format!(
            "SELECT p.id, p.store_id, p.category_id, c.name, p.name, p.sku_code, p.barcode, p.barcode_type,
                    p.photo_path, p.unit, p.has_variants, p.track_stock, p.stock_qty,
                    p.min_stock_alert, p.cost_price, p.sell_price, p.is_favorite, p.updated_hlc
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE p.store_id = ?1
               AND p.deleted_at IS NULL
               AND (p.name LIKE ?2 OR COALESCE(p.barcode, '') LIKE ?2 OR COALESCE(p.sku_code, '') LIKE ?2)
               AND (?3 IS NULL OR p.category_id = ?3)
               AND (?4 = 0 OR p.is_favorite = 1)
               AND (?5 = 0 OR p.track_stock = 1)
             ORDER BY {order_clause}"
        );

        let mut stmt = conn.prepare(&sql).map_err(map_db_err)?;
        let fav_flag = if query.favorites_only.unwrap_or(false) { 1 } else { 0 };
        let track_flag = if query.tracked_stock_only.unwrap_or(false) { 1 } else { 0 };

        let rows = stmt
            .query_map(
                params![ctx.store_id, search_like, query.category_id, fav_flag, track_flag],
                |r| {
                    let raw_cost: i64 = r.get(14)?;
                    Ok(Product {
                        id: r.get(0)?,
                        store_id: r.get(1)?,
                        category_id: r.get(2)?,
                        category_name: r.get(3)?,
                        name: r.get(4)?,
                        sku_code: r.get(5)?,
                        barcode: r.get(6)?,
                        barcode_type: r.get(7)?,
                        photo_path: r.get(8)?,
                        unit: r.get(9)?,
                        has_variants: r.get::<_, i64>(10)? != 0,
                        track_stock: r.get::<_, i64>(11)? != 0,
                        stock_qty: r.get(12)?,
                        min_stock_alert: r.get(13)?,
                        cost_price: if can_view_cost { Some(raw_cost) } else { None },
                        sell_price: r.get(15)?,
                        is_favorite: r.get::<_, i64>(16)? != 0,
                        variants: Vec::new(),
                        wholesale_tiers: Vec::new(),
                        updated_hlc: r.get(17)?,
                    })
                },
            )
            .map_err(map_db_err)?;

        let mut products = Vec::new();
        for r in rows {
            let mut prod = r.map_err(map_db_err)?;
            prod.variants = load_variants(&conn, &prod.id, can_view_cost)?;
            prod.wholesale_tiers = load_wholesale_tiers(&conn, &prod.id)?;

            let keep = match query.wholesale_filter.as_deref() {
                Some("has_tiers") => !prod.wholesale_tiers.is_empty(),
                Some("no_tiers") => prod.wholesale_tiers.is_empty(),
                _ => true,
            };
            if keep {
                products.push(prod);
            }
        }
        Ok(products)
    }

    pub fn find_product_by_barcode(&self, ctx: &AuthContext, barcode: &str) -> DomainResult<Option<Product>> {
        let can_view_cost = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewCostPrice);
        let conn = self.conn()?;
        let code = barcode.trim();
        let prod_id: Option<String> = conn
            .query_row(
                "SELECT id FROM products
                  WHERE store_id = ?1
                    AND (barcode = ?2 OR LOWER(COALESCE(sku_code, '')) = LOWER(?2))
                    AND deleted_at IS NULL
                 UNION
                 SELECT pv.product_id FROM product_variants pv
                  JOIN products p ON p.id = pv.product_id
                  WHERE pv.barcode = ?2 AND pv.deleted_at IS NULL
                    AND p.store_id = ?1 AND p.deleted_at IS NULL
                 LIMIT 1",
                params![ctx.store_id, code],
                |r| r.get(0),
            )
            .ok();

        match prod_id {
            Some(id) => self.get_product_by_id_inner(&conn, &id, can_view_cost).map(Some),
            None => Ok(None),
        }
    }

    fn get_product_by_id_inner(
        &self,
        conn: &rusqlite::Connection,
        product_id: &str,
        can_view_cost: bool,
    ) -> DomainResult<Product> {
        let mut prod = conn
            .query_row(
                "SELECT p.id, p.store_id, p.category_id, c.name, p.name, p.sku_code, p.barcode, p.barcode_type,
                        p.photo_path, p.unit, p.has_variants, p.track_stock, p.stock_qty,
                        p.min_stock_alert, p.cost_price, p.sell_price, p.is_favorite, p.updated_hlc
                 FROM products p
                 LEFT JOIN categories c ON c.id = p.category_id
                 WHERE p.id = ?1 AND p.deleted_at IS NULL",
                params![product_id],
                |r| {
                    let raw_cost: i64 = r.get(14)?;
                    Ok(Product {
                        id: r.get(0)?,
                        store_id: r.get(1)?,
                        category_id: r.get(2)?,
                        category_name: r.get(3)?,
                        name: r.get(4)?,
                        sku_code: r.get(5)?,
                        barcode: r.get(6)?,
                        barcode_type: r.get(7)?,
                        photo_path: r.get(8)?,
                        unit: r.get(9)?,
                        has_variants: r.get::<_, i64>(10)? != 0,
                        track_stock: r.get::<_, i64>(11)? != 0,
                        stock_qty: r.get(12)?,
                        min_stock_alert: r.get(13)?,
                        cost_price: if can_view_cost { Some(raw_cost) } else { None },
                        sell_price: r.get(15)?,
                        is_favorite: r.get::<_, i64>(16)? != 0,
                        variants: Vec::new(),
                        wholesale_tiers: Vec::new(),
                        updated_hlc: r.get(17)?,
                    })
                },
            )
            .map_err(|_| DomainError::NotFound(format!("Produk {product_id}")))?;

        prod.variants = load_variants(conn, &prod.id, can_view_cost)?;
        prod.wholesale_tiers = load_wholesale_tiers(conn, &prod.id)?;
        Ok(prod)
    }

    pub fn upsert_product(&self, ctx: &AuthContext, input: UpsertProductInput) -> DomainResult<Product> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageProducts)?;
        if input.name.trim().is_empty() {
            return Err(DomainError::Validation("Nama produk wajib diisi".into()));
        }
        if !input.stock_qty.is_finite() || input.stock_qty < 0.0 {
            return Err(DomainError::Validation("Jumlah stok harus angka valid >= 0".into()));
        }
        if let Some(alert) = input.min_stock_alert {
            if !alert.is_finite() || alert < 0.0 {
                return Err(DomainError::Validation("Batas stok menipis harus >= 0".into()));
            }
        }
        if input.cost_price < 0 || input.sell_price < 0 {
            return Err(DomainError::Validation("Harga modal & harga jual tidak boleh negatif".into()));
        }

        let can_view_cost = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewCostPrice);
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        let id = input.id.clone().unwrap_or_else(new_ulid);
        let barcode_type = input.barcode_type.unwrap_or_else(|| "CODE128".into());
        let unit = if input.unit.trim().is_empty() { "pcs" } else { input.unit.trim() };

        // Preserve existing pricing & SKU when updating, and enforce Zero-Pricing & Anti Price-Wiping for non-cost roles (e.g. ADMIN_STOK)
        let existing: Option<(Option<String>, i64, i64)> = tx
            .query_row(
                "SELECT sku_code, cost_price, sell_price FROM products WHERE id = ?1 AND store_id = ?2",
                params![id, ctx.store_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();

        let (effective_cost, effective_sell) = match (&existing, can_view_cost) {
            (Some((_, prev_cost, prev_sell)), false) => (*prev_cost, *prev_sell),
            (None, false) => (0, 0),
            (_, true) => (input.cost_price, input.sell_price),
        };

        let sku_code: String = input
            .sku_code
            .as_deref()
            .map(|s| s.trim().to_uppercase())
            .filter(|s| !s.is_empty())
            .or_else(|| existing.as_ref().and_then(|(s, _, _)| s.clone()))
            .unwrap_or_else(|| {
                let mut next_num: i64 = tx
                    .query_row(
                        "SELECT COUNT(1) + 1 FROM products WHERE store_id = ?1",
                        params![ctx.store_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(1);
                loop {
                    let candidate = format!("BRG-{next_num:03}");
                    let exists: i64 = tx
                        .query_row(
                            "SELECT COUNT(1) FROM products WHERE store_id = ?1 AND UPPER(COALESCE(sku_code, '')) = ?2",
                            params![ctx.store_id, candidate],
                            |r| r.get(0),
                        )
                        .unwrap_or(0);
                    if exists == 0 {
                        break candidate;
                    }
                    next_num += 1;
                }
            });

        tx.execute(
            "INSERT INTO products (id, store_id, category_id, name, sku_code, barcode, barcode_type, photo_path, unit, has_variants, track_stock, stock_qty, min_stock_alert, cost_price, sell_price, is_favorite, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)
             ON CONFLICT(id) DO UPDATE SET
               category_id = excluded.category_id,
               name = excluded.name,
               sku_code = excluded.sku_code,
               barcode = excluded.barcode,
               barcode_type = excluded.barcode_type,
               photo_path = excluded.photo_path,
               unit = excluded.unit,
               has_variants = excluded.has_variants,
               track_stock = excluded.track_stock,
               stock_qty = excluded.stock_qty,
               min_stock_alert = excluded.min_stock_alert,
               cost_price = excluded.cost_price,
               sell_price = excluded.sell_price,
               is_favorite = excluded.is_favorite,
               updated_hlc = excluded.updated_hlc,
               updated_at = excluded.updated_at",
            params![
                id,
                ctx.store_id,
                input.category_id,
                input.name.trim(),
                sku_code,
                input.barcode.as_deref().filter(|b| !b.trim().is_empty()),
                barcode_type,
                input.photo_path,
                unit,
                input.has_variants as i64,
                input.track_stock as i64,
                input.stock_qty,
                input.min_stock_alert.unwrap_or(5.0),
                effective_cost,
                effective_sell,
                input.is_favorite.unwrap_or(false) as i64,
                hlc,
                now
            ],
        )
        .map_err(map_db_err)?;

        if let Some(variants) = &input.variants {
            for v in variants {
                if v.variant_name.trim().is_empty() {
                    return Err(DomainError::Validation("Nama varian wajib diisi".into()));
                }
                if !v.stock_qty.is_finite() || v.stock_qty < 0.0 {
                    return Err(DomainError::Validation("Stok varian harus angka valid >= 0".into()));
                }
                if v.cost_price < 0 || v.sell_price < 0 {
                    return Err(DomainError::Validation("Harga modal & jual varian tidak boleh negatif".into()));
                }
            }

            tx.execute(
                "UPDATE product_variants SET deleted_at = ?1 WHERE product_id = ?2",
                params![now, id],
            )
            .map_err(map_db_err)?;

            for v in variants {
                let vid = v.id.clone().unwrap_or_else(new_ulid);
                let (v_cost, v_sell) = if !can_view_cost {
                    tx.query_row(
                        "SELECT cost_price, sell_price FROM product_variants WHERE id = ?1 AND product_id = ?2",
                        params![vid, id],
                        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                    )
                    .unwrap_or((0, 0))
                } else {
                    (v.cost_price, v.sell_price)
                };
                tx.execute(
                    "INSERT INTO product_variants (id, product_id, variant_name, barcode, unit, stock_qty, cost_price, sell_price, deleted_at, updated_hlc, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?10)
                     ON CONFLICT(id) DO UPDATE SET
                       variant_name = excluded.variant_name,
                       barcode = excluded.barcode,
                       unit = excluded.unit,
                       stock_qty = excluded.stock_qty,
                       cost_price = excluded.cost_price,
                       sell_price = excluded.sell_price,
                       deleted_at = NULL,
                       updated_hlc = excluded.updated_hlc,
                       updated_at = excluded.updated_at",
                    params![
                        vid,
                        id,
                        v.variant_name.trim(),
                        v.barcode.as_deref().filter(|b| !b.trim().is_empty()),
                        v.unit.trim(),
                        v.stock_qty,
                        v_cost,
                        v_sell,
                        hlc,
                        now
                    ],
                )
                .map_err(map_db_err)?;
            }

            if input.has_variants && !variants.is_empty() {
                tx.execute(
                    "UPDATE products SET stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0) WHERE id = ?1",
                    params![id],
                )
                .map_err(map_db_err)?;
            }
        }

        let product_for_sync = self.get_product_by_id_inner(&tx, &id, true)?;
        outbox::enqueue_event(&tx, &ctx.device_id, "PRODUCT", &id, "PRODUCT_UPSERTED", &product_for_sync)?;
        let product_for_caller = self.get_product_by_id_inner(&tx, &id, can_view_cost)?;
        tx.commit().map_err(map_db_err)?;
        Ok(product_for_caller)
    }

    pub fn duplicate_product(&self, ctx: &AuthContext, product_id: &str) -> DomainResult<Product> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageProducts)?;
        let conn = self.conn()?;
        let original = self.get_product_by_id_inner(&conn, product_id, true)?;
        if original.store_id != ctx.store_id {
            return Err(DomainError::NotFound(format!("Produk {product_id}")));
        }
        drop(conn);

        self.upsert_product(
            ctx,
            UpsertProductInput {
                id: None,
                category_id: original.category_id,
                name: format!("{} (Salinan)", original.name),
                sku_code: None,
                barcode: None,
                barcode_type: Some(original.barcode_type),
                photo_path: original.photo_path,
                unit: original.unit,
                has_variants: original.has_variants,
                track_stock: original.track_stock,
                stock_qty: 0.0,
                min_stock_alert: Some(original.min_stock_alert),
                cost_price: original.cost_price.unwrap_or(0),
                sell_price: original.sell_price,
                is_favorite: Some(original.is_favorite),
                variants: Some(
                    original
                        .variants
                        .into_iter()
                        .map(|v| VariantInput {
                            id: None,
                            variant_name: v.variant_name,
                            barcode: None,
                            unit: v.unit,
                            stock_qty: 0.0,
                            cost_price: v.cost_price.unwrap_or(0),
                            sell_price: v.sell_price,
                        })
                        .collect(),
                ),
            },
        )
    }

    pub fn toggle_favorite(&self, ctx: &AuthContext, product_id: &str, is_favorite: bool) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageProducts)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let hlc = next_hlc(&ctx.device_id);
        let now = now_iso();
        tx.execute(
            "UPDATE products SET is_favorite = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4 AND store_id = ?5",
            params![is_favorite as i64, hlc, now, product_id, ctx.store_id],
        )
        .map_err(map_db_err)?;
        outbox::enqueue_event(
            &tx,
            &ctx.device_id,
            "PRODUCT",
            product_id,
            "PRODUCT_FAVORITE_TOGGLED",
            &serde_json::json!({ "id": product_id, "is_favorite": is_favorite }),
        )?;
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    pub fn delete_product(&self, ctx: &AuthContext, product_id: &str) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::DeleteProducts)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        tx.execute(
            "UPDATE products SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3 AND store_id = ?4",
            params![now, hlc, product_id, ctx.store_id],
        )
        .map_err(map_db_err)?;
        let _ = tx.execute(
            "UPDATE product_variants SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE product_id = ?3 AND deleted_at IS NULL",
            params![now, hlc, product_id],
        );
        outbox::enqueue_event(
            &tx,
            &ctx.device_id,
            "PRODUCT",
            product_id,
            "PRODUCT_DELETED",
            &serde_json::json!({ "id": product_id }),
        )?;
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    // ── WHOLESALE TIERS (HARGA GROSIR) ──────────────────────────────────────
    pub fn set_wholesale_tiers(
        &self,
        ctx: &AuthContext,
        product_id: &str,
        variant_id: Option<&str>,
        tiers: &[WholesaleTierInput],
    ) -> DomainResult<Vec<WholesaleTier>> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageWholesale)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);

        let owns_product: i64 = tx
            .query_row(
                "SELECT COUNT(1) FROM products WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL",
                params![product_id, ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if owns_product == 0 {
            return Err(DomainError::NotFound(format!("Produk {product_id}")));
        }

        tx.execute(
            "UPDATE wholesale_prices SET deleted_at = ?1 WHERE product_id = ?2 AND COALESCE(variant_id, '') = COALESCE(?3, '')",
            params![now, product_id, variant_id],
        )
        .map_err(map_db_err)?;

        let mut saved = Vec::new();
        for t in tiers {
            if !t.min_qty.is_finite() || t.min_qty <= 0.0 || t.wholesale_price < 0 {
                return Err(DomainError::Validation("Minimal qty & harga grosir harus valid".into()));
            }
            let tid = new_ulid();
            tx.execute(
                "INSERT INTO wholesale_prices (id, product_id, variant_id, min_qty, wholesale_price, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![tid, product_id, variant_id, t.min_qty, t.wholesale_price, hlc, now],
            )
            .map_err(map_db_err)?;
            saved.push(WholesaleTier {
                id: tid,
                product_id: product_id.to_string(),
                variant_id: variant_id.map(str::to_string),
                min_qty: t.min_qty,
                wholesale_price: t.wholesale_price,
            });
        }

        outbox::enqueue_event(
            &tx,
            &ctx.device_id,
            "WHOLESALE",
            product_id,
            "WHOLESALE_UPDATED",
            &saved,
        )?;
        tx.commit().map_err(map_db_err)?;
        Ok(saved)
    }

    // ── STOCK MANAGEMENT (TAMBAH, REVISI, BUANG + RIWAYAT) ──────────────────
    pub fn adjust_stock(&self, ctx: &AuthContext, input: StockAdjustInput) -> DomainResult<StockMovement> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageStock)?;
        if !input.quantity.is_finite() {
            return Err(DomainError::Validation("Jumlah stok harus berupa angka valid".into()));
        }
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);

        let allow_neg_stock: bool = tx
            .query_row(
                "SELECT allow_neg_stock FROM stores WHERE id = ?1",
                params![ctx.store_id],
                |r| Ok(r.get::<_, i64>(0)? != 0),
            )
            .unwrap_or(true);

        let (p_has_variants, p_stock_qty): (bool, f64) = tx
            .query_row(
                "SELECT has_variants, stock_qty FROM products WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL",
                params![input.product_id, ctx.store_id],
                |r| Ok((r.get::<_, i64>(0)? != 0, r.get(1)?)),
            )
            .map_err(|_| DomainError::NotFound(format!("Produk {}", input.product_id)))?;

        if p_has_variants && input.variant_id.as_deref().map(str::trim).unwrap_or("").is_empty() {
            return Err(DomainError::Validation(
                "Produk ini memiliki varian — pilih varian untuk penyesuaian stok".into(),
            ));
        }

        let current_stock: f64 = if let Some(vid) = &input.variant_id {
            tx.query_row(
                "SELECT v.stock_qty FROM product_variants v
                 JOIN products p ON p.id = v.product_id
                 WHERE v.id = ?1 AND v.product_id = ?2 AND p.store_id = ?3 AND v.deleted_at IS NULL AND p.deleted_at IS NULL",
                params![vid, input.product_id, ctx.store_id],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::NotFound(format!("Varian {vid}")))?
        } else {
            p_stock_qty
        };

        let (delta, new_stock) = match input.movement_type {
            StockMovementType::Restock => {
                if input.quantity <= 0.0 {
                    return Err(DomainError::Validation("Jumlah restock harus lebih dari 0".into()));
                }
                let d = input.quantity.abs();
                (d, current_stock + d)
            }
            StockMovementType::Waste => {
                if input.quantity <= 0.0 {
                    return Err(DomainError::Validation("Jumlah barang rusak/buang harus lebih dari 0".into()));
                }
                let d = -input.quantity.abs();
                let next = current_stock + d;
                if !allow_neg_stock && next < 0.0 {
                    return Err(DomainError::Validation(format!(
                        "Stok tidak mencukupi (tersedia {current_stock}, dikurangi {})",
                        input.quantity.abs()
                    )));
                }
                (d, next)
            }
            StockMovementType::Revision => {
                if input.quantity < 0.0 {
                    return Err(DomainError::Validation("Stok revisi tidak boleh negatif".into()));
                }
                let target = input.quantity;
                (target - current_stock, target)
            }
            _ => {
                return Err(DomainError::Validation(
                    "Gunakan RESTOCK, REVISION, atau WASTE untuk penyesuaian manual".into(),
                ));
            }
        };

        if let Some(vid) = &input.variant_id {
            tx.execute(
                "UPDATE product_variants SET stock_qty = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                params![new_stock, hlc, now, vid],
            )
            .map_err(map_db_err)?;
            // Keep parent product total stock synchronized with sum of active variants
            tx.execute(
                "UPDATE products SET track_stock = 1, stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0), updated_hlc = ?2, updated_at = ?3 WHERE id = ?1",
                params![input.product_id, hlc, now],
            )
            .map_err(map_db_err)?;
        } else {
            tx.execute(
                "UPDATE products SET track_stock = 1, stock_qty = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                params![new_stock, hlc, now, input.product_id],
            )
            .map_err(map_db_err)?;
        }

        let mov_id = new_ulid();
        tx.execute(
            "INSERT INTO stock_movements (id, store_id, product_id, variant_id, user_id, movement_type, qty_delta, stock_after, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                mov_id,
                ctx.store_id,
                input.product_id,
                input.variant_id,
                ctx.user_id,
                input.movement_type.as_str(),
                delta,
                new_stock,
                input.note,
                now
            ],
        )
        .map_err(map_db_err)?;

        let mov = StockMovement {
            id: mov_id.clone(),
            store_id: ctx.store_id.clone(),
            product_id: input.product_id,
            product_name: None,
            variant_id: input.variant_id,
            user_id: ctx.user_id.clone(),
            user_name: Some(ctx.full_name.clone()),
            movement_type: input.movement_type,
            qty_delta: delta,
            stock_after: new_stock,
            reference_id: None,
            note: input.note,
            created_at: now,
        };

        outbox::enqueue_event(&tx, &ctx.device_id, "STOCK_MOVEMENT", &mov_id, "STOCK_ADJUSTED", &mov)?;
        tx.commit().map_err(map_db_err)?;
        Ok(mov)
    }

    pub fn list_stock_movements(
        &self,
        ctx: &AuthContext,
        product_id: Option<&str>,
        movement_type: Option<&str>,
        date_from: Option<&str>,
        date_to: Option<&str>,
    ) -> DomainResult<Vec<StockMovement>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT m.id, m.store_id, m.product_id, p.name, m.variant_id, m.user_id, u.full_name,
                        m.movement_type, m.qty_delta, m.stock_after, m.reference_id, m.note, m.created_at
                 FROM stock_movements m
                 JOIN products p ON p.id = m.product_id
                 LEFT JOIN users u ON u.id = m.user_id
                 WHERE m.store_id = ?1
                   AND (?2 IS NULL OR m.product_id = ?2)
                   AND (?3 IS NULL OR m.movement_type = ?3)
                   AND (?4 IS NULL OR substr(m.created_at, 1, 10) >= ?4)
                   AND (?5 IS NULL OR substr(m.created_at, 1, 10) <= ?5)
                 ORDER BY m.created_at DESC
                 LIMIT 500",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map(
                params![ctx.store_id, product_id, movement_type, date_from, date_to],
                |r| {
                    let mt_str: String = r.get(7)?;
                    let mt = match mt_str.as_str() {
                        "RESTOCK" => StockMovementType::Restock,
                        "REVISION" => StockMovementType::Revision,
                        "WASTE" => StockMovementType::Waste,
                        "VOID_RETURN" => StockMovementType::VoidReturn,
                        _ => StockMovementType::Usage,
                    };
                    Ok(StockMovement {
                        id: r.get(0)?,
                        store_id: r.get(1)?,
                        product_id: r.get(2)?,
                        product_name: r.get(3)?,
                        variant_id: r.get(4)?,
                        user_id: r.get(5)?,
                        user_name: r.get(6)?,
                        movement_type: mt,
                        qty_delta: r.get(8)?,
                        stock_after: r.get(9)?,
                        reference_id: r.get(10)?,
                        note: r.get(11)?,
                        created_at: r.get(12)?,
                    })
                },
            )
            .map_err(map_db_err)?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(map_db_err)?);
        }
        Ok(list)
    }
}

fn load_variants(
    conn: &rusqlite::Connection,
    product_id: &str,
    can_view_cost: bool,
) -> DomainResult<Vec<ProductVariant>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, product_id, variant_name, barcode, unit, stock_qty, cost_price, sell_price
             FROM product_variants
             WHERE product_id = ?1 AND deleted_at IS NULL
             ORDER BY variant_name ASC",
        )
        .map_err(map_db_err)?;

    let rows = stmt
        .query_map(params![product_id], |r| {
            let raw_cost: i64 = r.get(6)?;
            Ok(ProductVariant {
                id: r.get(0)?,
                product_id: r.get(1)?,
                variant_name: r.get(2)?,
                barcode: r.get(3)?,
                unit: r.get(4)?,
                stock_qty: r.get(5)?,
                cost_price: if can_view_cost { Some(raw_cost) } else { None },
                sell_price: r.get(7)?,
            })
        })
        .map_err(map_db_err)?;

    let mut list = Vec::new();
    for r in rows {
        list.push(r.map_err(map_db_err)?);
    }
    Ok(list)
}

fn load_wholesale_tiers(
    conn: &rusqlite::Connection,
    product_id: &str,
) -> DomainResult<Vec<WholesaleTier>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, product_id, variant_id, min_qty, wholesale_price
             FROM wholesale_prices
             WHERE product_id = ?1 AND deleted_at IS NULL
             ORDER BY min_qty ASC",
        )
        .map_err(map_db_err)?;

    let rows = stmt
        .query_map(params![product_id], |r| {
            Ok(WholesaleTier {
                id: r.get(0)?,
                product_id: r.get(1)?,
                variant_id: r.get(2)?,
                min_qty: r.get(3)?,
                wholesale_price: r.get(4)?,
            })
        })
        .map_err(map_db_err)?;

    let mut list = Vec::new();
    for r in rows {
        list.push(r.map_err(map_db_err)?);
    }
    Ok(list)
}
