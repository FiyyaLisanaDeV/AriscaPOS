use crate::{AuthContext, Database, map_db_err, outbox};
use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use pos_core::hlc::{new_ulid, next_hlc, now_iso};
use pos_core::models::{PublicUser, Shift};
use pos_core::rbac::{Permission, Role, require_permission};
use pos_core::{DomainError, DomainResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const MAX_AUTH_FAILURES: u32 = 5;
const AUTH_LOCKOUT_SECS: u64 = 30;

static LOGIN_ATTEMPTS: LazyLock<Mutex<HashMap<String, (u32, Instant)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn check_rate_limit(bucket: &str) -> DomainResult<()> {
    let mut map = LOGIN_ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((fails, last_at)) = map.get(bucket).copied() {
        if fails >= MAX_AUTH_FAILURES {
            let elapsed = last_at.elapsed();
            if elapsed < Duration::from_secs(AUTH_LOCKOUT_SECS) {
                let wait = AUTH_LOCKOUT_SECS.saturating_sub(elapsed.as_secs()).max(1);
                return Err(DomainError::Unauthorized(format!(
                    "Terlalu banyak percobaan gagal. Coba lagi dalam {wait} detik."
                )));
            }
            map.remove(bucket);
        }
    }
    Ok(())
}

fn record_auth_failure(bucket: &str) {
    let mut map = LOGIN_ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry(bucket.to_string()).or_insert((0, Instant::now()));
    if entry.1.elapsed() >= Duration::from_secs(AUTH_LOCKOUT_SECS) {
        *entry = (1, Instant::now());
    } else {
        entry.0 = entry.0.saturating_add(1);
        entry.1 = Instant::now();
    }
}

fn clear_auth_failures(bucket: &str) {
    let mut map = LOGIN_ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
    map.remove(bucket);
}

pub fn hash_secret(secret: &str) -> DomainResult<String> {
    Argon2::default()
        .hash_password(secret.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| DomainError::Internal(format!("Hash error: {e}")))
}

pub fn verify_secret(secret: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(secret.as_bytes(), &parsed)
        .is_ok()
}

fn map_role_to_enterprise(role: Role) -> &'static str {
    match role {
        Role::Owner => "OWNER",
        Role::AdminStok | Role::Manager => "ADMIN_STOK",
        Role::AdminKeuangan => "ADMIN_KEUANGAN",
        Role::Kasir => "KASIR",
        Role::Dev => "DEV",
    }
}

fn validate_pin_format(pin: &str) -> DomainResult<()> {
    if pin.len() != 6 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(DomainError::Validation(
            "PIN harus terdiri dari tepat 6 angka (0-9)".into(),
        ));
    }
    Ok(())
}

fn ensure_pin_unique(
    conn: &rusqlite::Connection,
    store_id: &str,
    pin: &str,
    exclude_user_id: Option<&str>,
) -> DomainResult<()> {
    let mut stmt = conn
        .prepare(
            "SELECT id, pin_hash FROM users WHERE store_id = ?1 AND pin_hash IS NOT NULL",
        )
        .map_err(map_db_err)?;
    let rows = stmt
        .query_map(params![store_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(map_db_err)?;
    for row in rows.flatten() {
        if exclude_user_id == Some(row.0.as_str()) {
            continue;
        }
        if verify_secret(pin, &row.1) {
            return Err(DomainError::Conflict(
                "PIN ini sudah digunakan oleh akun staf lain — gunakan 6 angka berbeda".into(),
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateUserInput {
    pub username: String,
    pub full_name: String,
    pub role: Role,
    pub password: String,
    pub pin: Option<String>,
    pub permissions: Option<HashMap<String, bool>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateUserInput {
    pub full_name: Option<String>,
    pub role: Option<Role>,
    pub is_active: Option<bool>,
    pub pin: Option<String>,
}

impl Database {
    pub fn login_with_password(
        &self,
        username: &str,
        password: &str,
    ) -> DomainResult<(PublicUser, AuthContext)> {
        let normalized = username.trim().to_lowercase();
        let bucket = format!("pw:{normalized}");
        check_rate_limit(&bucket)?;

        let conn = self.conn()?;
        let row = match conn.query_row(
            "SELECT id, store_id, username, full_name, role, password_hash, permissions_json, is_active, created_at
             FROM users
             WHERE username = ?1",
            params![normalized],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                ))
            },
        ) {
            Ok(r) => r,
            Err(_) => {
                record_auth_failure(&bucket);
                return Err(DomainError::Unauthorized("Username atau password salah".into()));
            }
        };

        if !verify_secret(password, &row.5) || row.7 == 0 {
            record_auth_failure(&bucket);
            return Err(DomainError::Unauthorized("Username atau password salah".into()));
        }

        clear_auth_failures(&bucket);
        let role = Role::from_str_checked(&row.4)?;
        let permissions: HashMap<String, bool> =
            serde_json::from_str(&row.6).unwrap_or_default();

        let user = PublicUser {
            id: row.0.clone(),
            store_id: row.1.clone(),
            username: row.2,
            full_name: row.3.clone(),
            role,
            permissions: permissions.clone(),
            is_active: true,
            created_at: row.8,
        };
        let ctx = AuthContext {
            user_id: row.0,
            full_name: row.3,
            store_id: row.1,
            role,
            permissions,
            device_id: self.device_id.clone(),
        };
        Ok((user, ctx))
    }

    pub fn login_with_pin(&self, pin: &str) -> DomainResult<(PublicUser, AuthContext)> {
        let bucket = "pin:global";
        check_rate_limit(bucket)?;

        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, username, full_name, role, pin_hash, permissions_json, created_at
                 FROM users
                 WHERE is_active = 1 AND pin_hash IS NOT NULL",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            })
            .map_err(map_db_err)?;

        for r in rows {
            let row = r.map_err(map_db_err)?;
            if verify_secret(pin, &row.5) {
                clear_auth_failures(bucket);
                let role = Role::from_str_checked(&row.4)?;
                let permissions: HashMap<String, bool> =
                    serde_json::from_str(&row.6).unwrap_or_default();
                let user = PublicUser {
                    id: row.0.clone(),
                    store_id: row.1.clone(),
                    username: row.2,
                    full_name: row.3.clone(),
                    role,
                    permissions: permissions.clone(),
                    is_active: true,
                    created_at: row.7,
                };
                let ctx = AuthContext {
                    user_id: row.0,
                    full_name: row.3,
                    store_id: row.1,
                    role,
                    permissions,
                    device_id: self.device_id.clone(),
                };
                return Ok((user, ctx));
            }
        }
        record_auth_failure(bucket);
        Err(DomainError::Unauthorized("PIN tidak valid".into()))
    }

    /// Offline PIN override verification (e.g., Kasir wants to void an order or apply >5% discount).
    pub fn verify_owner_pin(&self, pin: &str) -> DomainResult<bool> {
        self.verify_owner_pin_for_store(None, pin)
    }

    pub fn verify_owner_pin_for_store(&self, store_id: Option<&str>, pin: &str) -> DomainResult<bool> {
        let conn = self.conn()?;
        Self::verify_owner_pin_conn(&conn, store_id, pin)
    }

    pub fn verify_owner_pin_conn(conn: &rusqlite::Connection, store_id: Option<&str>, pin: &str) -> DomainResult<bool> {
        let bucket = format!("owner-pin:{}", store_id.unwrap_or("global"));
        check_rate_limit(&bucket)?;

        let hashes: Vec<String> = if let Some(sid) = store_id {
            let mut stmt = conn
                .prepare(
                    "SELECT pin_hash FROM users WHERE store_id = ?1 AND role = 'OWNER' AND is_active = 1 AND pin_hash IS NOT NULL",
                )
                .map_err(map_db_err)?;
            stmt.query_map(params![sid], |r| r.get::<_, String>(0))
                .map_err(map_db_err)?
                .filter_map(Result::ok)
                .collect()
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT pin_hash FROM users WHERE role = 'OWNER' AND is_active = 1 AND pin_hash IS NOT NULL",
                )
                .map_err(map_db_err)?;
            stmt.query_map([], |r| r.get::<_, String>(0))
                .map_err(map_db_err)?
                .filter_map(Result::ok)
                .collect()
        };

        for hash in hashes {
            if verify_secret(pin.trim(), &hash) {
                clear_auth_failures(&bucket);
                return Ok(true);
            }
        }
        record_auth_failure(&bucket);
        Ok(false)
    }

    /// Returns true if the currently authenticated OWNER is still using default seeded credentials
    /// (`owner123` password or `123456` PIN), so the UI can show a Go-Live security reminder.
    pub fn is_using_default_owner_credentials(&self, ctx: &AuthContext) -> DomainResult<bool> {
        if ctx.role != Role::Owner {
            return Ok(false);
        }
        let conn = self.conn()?;
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT password_hash, pin_hash FROM users WHERE id = ?1",
                params![ctx.user_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        if let Some((pw_hash, pin_hash)) = row {
            if verify_secret("owner123", &pw_hash) {
                return Ok(true);
            }
            if let Some(ph) = pin_hash {
                if verify_secret("123456", &ph) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    pub fn list_users(&self, ctx: &AuthContext) -> DomainResult<Vec<PublicUser>> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageUsers)?;
        let conn = self.conn()?;
        let sql = if ctx.role == Role::Dev {
            "SELECT id, store_id, username, full_name, role, permissions_json, is_active, created_at
             FROM users
             WHERE store_id = ?1
             ORDER BY role DESC, full_name ASC"
        } else {
            "SELECT id, store_id, username, full_name, role, permissions_json, is_active, created_at
             FROM users
             WHERE store_id = ?1 AND role != 'DEV'
             ORDER BY role DESC, full_name ASC"
        };
        let mut stmt = conn.prepare(sql).map_err(map_db_err)?;
        let rows = stmt
            .query_map(params![ctx.store_id], |r| {
                let role_str: String = r.get(4)?;
                let perms_str: String = r.get(5)?;
                Ok(PublicUser {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    username: r.get(2)?,
                    full_name: r.get(3)?,
                    role: Role::from_str_checked(&role_str).unwrap_or(Role::Kasir),
                    permissions: serde_json::from_str(&perms_str).unwrap_or_default(),
                    is_active: r.get::<_, i64>(6)? != 0,
                    created_at: r.get(7)?,
                })
            })
            .map_err(map_db_err)?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(map_db_err)?);
        }
        Ok(list)
    }

    pub fn create_user(&self, ctx: &AuthContext, input: CreateUserInput) -> DomainResult<PublicUser> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageUsers)?;
        if input.username.trim().is_empty() || input.password.len() < 6 {
            return Err(DomainError::Validation(
                "Username wajib diisi dan password minimal 6 karakter".into(),
            ));
        }

        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let id = new_ulid();
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        let pw_hash = hash_secret(&input.password)?;
        let pin_hash = match &input.pin {
            Some(p) if !p.trim().is_empty() => {
                let clean = p.trim();
                validate_pin_format(clean)?;
                ensure_pin_unique(&tx, &ctx.store_id, clean, None)?;
                Some(hash_secret(clean)?)
            }
            _ => None,
        };
        let perms = input.permissions.unwrap_or_default();
        let perms_json = serde_json::to_string(&perms).unwrap_or_else(|_| "{}".into());

        tx.execute(
            "INSERT INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, ?10)",
            params![
                id,
                ctx.store_id,
                input.username.trim().to_lowercase(),
                input.full_name.trim(),
                input.role.as_str(),
                pw_hash,
                pin_hash,
                perms_json,
                hlc,
                now
            ],
        )
        .map_err(map_db_err)?;

        let _ = tx.execute(
            "INSERT INTO enterprise_users (id, store_id, username, full_name, role_code, password_hash, pin_hash, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8)
             ON CONFLICT(username) DO UPDATE SET
               full_name = excluded.full_name,
               role_code = excluded.role_code,
               password_hash = excluded.password_hash,
               pin_hash = excluded.pin_hash,
               is_active = 1,
               updated_at = excluded.updated_at",
            params![
                id,
                ctx.store_id,
                input.username.trim().to_lowercase(),
                input.full_name.trim(),
                map_role_to_enterprise(input.role),
                pw_hash,
                pin_hash,
                now
            ],
        );

        let user = PublicUser {
            id: id.clone(),
            store_id: ctx.store_id.clone(),
            username: input.username.trim().to_lowercase(),
            full_name: input.full_name.trim().to_string(),
            role: input.role,
            permissions: perms,
            is_active: true,
            created_at: now,
        };

        outbox::enqueue_event(&tx, &ctx.device_id, "USER", &id, "USER_CREATED", &user)?;
        tx.commit().map_err(map_db_err)?;
        Ok(user)
    }

    pub fn update_user(
        &self,
        ctx: &AuthContext,
        user_id: &str,
        patch: UpdateUserInput,
    ) -> DomainResult<PublicUser> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageUsers)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);

        let existing = tx
            .query_row(
                "SELECT id, store_id, username, full_name, role, pin_hash, permissions_json, is_active, created_at
                 FROM users WHERE id = ?1 AND store_id = ?2",
                params![user_id, ctx.store_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, i64>(7)? != 0,
                        r.get::<_, String>(8)?,
                    ))
                },
            )
            .map_err(|_| DomainError::NotFound(format!("User {user_id}")))?;

        let prev_role = Role::from_str_checked(&existing.4).unwrap_or(Role::Kasir);
        let new_full_name = patch
            .full_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or(existing.3);
        let new_role = patch.role.unwrap_or(prev_role);
        let new_is_active = patch.is_active.unwrap_or(existing.7);

        // Guard against deactivating or demoting the last active OWNER in the store
        if prev_role == Role::Owner && existing.7 && (new_role != Role::Owner || !new_is_active) {
            let active_owners: i64 = tx
                .query_row(
                    "SELECT COUNT(1) FROM users WHERE store_id = ?1 AND role = 'OWNER' AND is_active = 1",
                    params![ctx.store_id],
                    |r| r.get(0),
                )
                .unwrap_or(1);
            if active_owners <= 1 {
                return Err(DomainError::Validation(
                    "Tidak dapat menonaktifkan atau mengubah peran Pemilik Toko (Owner) aktif terakhir".into(),
                ));
            }
        }

        let new_pin_hash = match &patch.pin {
            Some(p) if !p.trim().is_empty() => {
                let clean = p.trim();
                validate_pin_format(clean)?;
                ensure_pin_unique(&tx, &ctx.store_id, clean, Some(user_id))?;
                Some(hash_secret(clean)?)
            }
            _ => existing.5,
        };

        tx.execute(
            "UPDATE users
             SET full_name = ?1, role = ?2, is_active = ?3, pin_hash = ?4, updated_hlc = ?5, updated_at = ?6
             WHERE id = ?7 AND store_id = ?8",
            params![
                new_full_name,
                new_role.as_str(),
                new_is_active as i64,
                new_pin_hash,
                hlc,
                now,
                user_id,
                ctx.store_id
            ],
        )
        .map_err(map_db_err)?;

        let _ = tx.execute(
            "UPDATE enterprise_users
             SET full_name = ?1, role_code = ?2, is_active = ?3, pin_hash = ?4, updated_at = ?5
             WHERE id = ?6 OR username = ?7",
            params![
                new_full_name,
                map_role_to_enterprise(new_role),
                new_is_active as i64,
                new_pin_hash,
                now,
                user_id,
                existing.2
            ],
        );

        let perms: HashMap<String, bool> = serde_json::from_str(&existing.6).unwrap_or_default();
        let updated = PublicUser {
            id: existing.0,
            store_id: existing.1,
            username: existing.2,
            full_name: new_full_name,
            role: new_role,
            permissions: perms,
            is_active: new_is_active,
            created_at: existing.8,
        };
        outbox::enqueue_event(&tx, &ctx.device_id, "USER", user_id, "USER_UPDATED", &updated)?;
        tx.commit().map_err(map_db_err)?;
        Ok(updated)
    }

    pub fn change_password(
        &self,
        ctx: &AuthContext,
        old_password: &str,
        new_password: &str,
    ) -> DomainResult<()> {
        if new_password.len() < 6 {
            return Err(DomainError::Validation("Password baru minimal 6 karakter".into()));
        }
        let conn = self.conn()?;
        let current_hash: String = conn
            .query_row(
                "SELECT password_hash FROM users WHERE id = ?1",
                params![ctx.user_id],
                |r| r.get(0),
            )
            .map_err(map_db_err)?;

        if !verify_secret(old_password, &current_hash) {
            return Err(DomainError::Unauthorized("Password lama tidak cocok".into()));
        }

        let new_hash = hash_secret(new_password)?;
        let now = now_iso();
        conn.execute(
            "UPDATE users SET password_hash = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
            params![new_hash, next_hlc(&ctx.device_id), now, ctx.user_id],
        )
        .map_err(map_db_err)?;
        let _ = conn.execute(
            "UPDATE enterprise_users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3 OR username = (SELECT username FROM users WHERE id = ?3)",
            params![new_hash, now, ctx.user_id],
        );
        Ok(())
    }

    pub fn open_shift(&self, ctx: &AuthContext, opening_cash: i64, notes: &str) -> DomainResult<Shift> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)?;
        if opening_cash < 0 {
            return Err(DomainError::Validation("Modal awal laci tidak boleh negatif".into()));
        }
        if let Some(existing) = self.get_active_shift(ctx)? {
            return Ok(existing);
        }
        let conn = self.conn()?;
        let id = new_ulid();
        let now = now_iso();
        conn.execute(
            "INSERT INTO shifts (id, store_id, user_id, device_id, opened_at, opening_cash, notes, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'OPEN')",
            params![id, ctx.store_id, ctx.user_id, ctx.device_id, now, opening_cash, notes],
        )
        .map_err(map_db_err)?;

        Ok(Shift {
            id,
            store_id: ctx.store_id.clone(),
            user_id: ctx.user_id.clone(),
            user_name: ctx.full_name.clone(),
            device_id: ctx.device_id.clone(),
            opened_at: now,
            closed_at: None,
            opening_cash,
            closing_cash: None,
            expected_cash: None,
            notes: notes.to_string(),
            status: "OPEN".into(),
        })
    }

    /// Mirrors an Enterprise `shift_reconciliations` row into `shifts` so `transactions.shift_id`
    /// foreign keys always resolve cleanly in SQLite WAL mode.
    pub fn mirror_enterprise_shift_open(
        &self,
        ctx: &AuthContext,
        shift_id: &str,
        opening_cash: i64,
        opened_at: &str,
    ) -> DomainResult<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT OR IGNORE INTO shifts (id, store_id, user_id, device_id, opened_at, opening_cash, notes, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', 'OPEN')",
            params![shift_id, ctx.store_id, ctx.user_id, ctx.device_id, opened_at, opening_cash],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    pub fn mirror_enterprise_shift_close(
        &self,
        shift_id: &str,
        closing_cash: i64,
        expected_cash: i64,
        notes: &str,
        closed_at: &str,
    ) -> DomainResult<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE shifts SET closed_at = ?1, closing_cash = ?2, expected_cash = ?3, notes = ?4, status = 'CLOSED' WHERE id = ?5",
            params![closed_at, closing_cash, expected_cash, notes, shift_id],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    pub fn get_active_shift(&self, ctx: &AuthContext) -> DomainResult<Option<Shift>> {
        let conn = self.conn()?;
        let row = conn
            .query_row(
                "SELECT s.id, s.store_id, s.user_id, u.full_name, s.device_id, s.opened_at, s.closed_at, s.opening_cash, s.closing_cash, s.expected_cash, s.notes, s.status
                 FROM shifts s
                 JOIN users u ON u.id = s.user_id
                 WHERE s.user_id = ?1 AND s.store_id = ?2 AND s.status = 'OPEN'
                 ORDER BY s.opened_at DESC
                 LIMIT 1",
                params![ctx.user_id, ctx.store_id],
                |r| {
                    Ok(Shift {
                        id: r.get(0)?,
                        store_id: r.get(1)?,
                        user_id: r.get(2)?,
                        user_name: r.get(3)?,
                        device_id: r.get(4)?,
                        opened_at: r.get(5)?,
                        closed_at: r.get(6)?,
                        opening_cash: r.get(7)?,
                        closing_cash: r.get(8)?,
                        expected_cash: r.get(9)?,
                        notes: r.get(10)?,
                        status: r.get(11)?,
                    })
                },
            )
            .ok();
        Ok(row)
    }

    pub fn close_shift(&self, ctx: &AuthContext, shift_id: &str, closing_cash: i64, notes: &str) -> DomainResult<Shift> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)?;
        if closing_cash < 0 {
            return Err(DomainError::Validation("Nominal uang fisik laci tidak boleh negatif".into()));
        }
        let conn = self.conn()?;
        let now = now_iso();

        let (owner_user_id, opening_cash, status): (String, i64, String) = conn
            .query_row(
                "SELECT user_id, opening_cash, status FROM shifts WHERE id = ?1 AND store_id = ?2",
                params![shift_id, ctx.store_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| DomainError::NotFound(format!("Shift {shift_id}")))?;

        if owner_user_id != ctx.user_id && ctx.role != Role::Owner {
            return Err(DomainError::Forbidden("Anda tidak berhak menutup shift kasir lain".into()));
        }
        if status != "OPEN" {
            return Err(DomainError::Conflict("Shift ini sudah ditutup sebelumnya".into()));
        }

        // Accurate net cash collected: sum cash payments collected in this shift,
        // deducting transaction change_amount once on the latest cash payment leg.
        let cash_sales: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(
                    MAX(0, tp.amount - CASE
                      WHEN t.change_amount > 0 AND tp.id = (
                        SELECT MAX(tp2.id)
                        FROM transaction_payments tp2
                        JOIN payment_methods pm2 ON pm2.id = tp2.payment_method_id
                        WHERE tp2.transaction_id = t.id AND pm2.kind = 'CASH'
                      ) THEN t.change_amount
                      ELSE 0
                    END)
                 ), 0)
                 FROM transaction_payments tp
                 JOIN transactions t ON t.id = tp.transaction_id
                 JOIN payment_methods pm ON pm.id = tp.payment_method_id
                 WHERE (tp.shift_id = ?1 OR (tp.shift_id IS NULL AND t.shift_id = ?1))
                   AND t.store_id = ?2
                   AND t.status != 'CANCELLED'
                   AND t.deleted_at IS NULL
                   AND pm.kind = 'CASH'",
                params![shift_id, ctx.store_id],
                |r| r.get(0),
            )
            .map_err(map_db_err)?;

        let expected = opening_cash + cash_sales;
        conn.execute(
            "UPDATE shifts SET closed_at = ?1, closing_cash = ?2, expected_cash = ?3, notes = ?4, status = 'CLOSED' WHERE id = ?5",
            params![now, closing_cash, expected, notes, shift_id],
        )
        .map_err(map_db_err)?;

        conn.query_row(
            "SELECT s.id, s.store_id, s.user_id, u.full_name, s.device_id, s.opened_at, s.closed_at, s.opening_cash, s.closing_cash, s.expected_cash, s.notes, s.status
             FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.id = ?1",
            params![shift_id],
            |r| {
                Ok(Shift {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    user_id: r.get(2)?,
                    user_name: r.get(3)?,
                    device_id: r.get(4)?,
                    opened_at: r.get(5)?,
                    closed_at: r.get(6)?,
                    opening_cash: r.get(7)?,
                    closing_cash: r.get(8)?,
                    expected_cash: r.get(9)?,
                    notes: r.get(10)?,
                    status: r.get(11)?,
                })
            },
        )
        .map_err(map_db_err)
    }
}
