import { invoke } from '@tauri-apps/api/core';
import type {
  DiagnosticLayer,
  DiagnosticLevel,
  DiagnosticLogInput,
  DiagnosticLogQuery,
  DiagnosticLogRecord,
  DiagnosticSummary,
  Product,
  PublicUser,
  StockMovement,
  Transaction,
} from '../../types/pos';
import { isTauriRuntime } from '../hardware/scanner';
import type { PosTransport } from '../transport/types';

const STORAGE_KEY = 'arisca_diag_ring_v1';
const MAX_RING_SIZE = 400;
const SENSITIVE_KEY_RE = /password|pin|token|secret/i;
const SLOW_OP_THRESHOLD_MS = 500;
const TOAST_CORRELATION_WINDOW_MS = 1800;

const SKIPPED_TRANSPORT_METHODS = new Set<string>([
  'appendDiagnosticLogs',
  'listDiagnosticLogs',
  'getDiagnosticSummary',
]);

function safeNowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix = 'diag'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getCurrentRoute(): string {
  if (typeof window !== 'undefined' && window.location) {
    return window.location.pathname || '/';
  }
  return '/';
}

function looksLikeLargeBase64OrDataUrl(str: string): boolean {
  if (str.length <= 512) return false;
  if (/^data:[a-z0-9.+-]+\/[a-z0-9.+-]+/i.test(str)) return true;
  const sample = str.slice(0, 128);
  return /^[A-Za-z0-9+/=_-]{64,}$/.test(sample);
}

/**
 * Recursively masks sensitive keys (`password`, `pin`, `token`, `secret`) and truncates
 * large base64/data-URL strings (>512 chars).
 */
export function redactPayload(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (looksLikeLargeBase64OrDataUrl(value)) {
      return `[LARGE_PAYLOAD ${value.length} chars]`;
    }
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
    };
  }
  if (typeof value !== 'object') return String(value);

  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactPayload(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactPayload(v, seen);
    }
  }
  return out;
}

/**
 * Summarizes responses for compact diagnostic storage.
 * For `list*` array responses, returns `{ count, first_id }`.
 */
export function summarizeResponse(actionName: string, res: unknown): unknown {
  if (actionName.startsWith('list') && Array.isArray(res)) {
    const first = res[0] as { id?: unknown } | undefined;
    return {
      count: res.length,
      first_id: first && first.id !== undefined ? first.id : null,
    };
  }
  return redactPayload(res);
}

function safeJsonStringify(value: unknown): string | null {
  if (value === undefined) return null;
  try {
    return JSON.stringify(redactPayload(value));
  } catch {
    return JSON.stringify(String(value));
  }
}

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

interface RecentFailure {
  trace_id: string;
  layer: DiagnosticLayer;
  action: string;
  status_code: string;
  error_message: string;
  ui_route: string;
  at_ms: number;
}

class DiagnosticLogCenter {
  private ring: DiagnosticLogRecord[] = [];
  private pendingFlush: DiagnosticLogInput[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private actor: PublicUser | null = null;
  private recentFailure: RecentFailure | null = null;
  private trapsInstalled = false;

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as DiagnosticLogRecord[];
      if (Array.isArray(parsed)) {
        this.ring = parsed.slice(-MAX_RING_SIZE);
      }
    } catch {
      this.ring = [];
    }
  }

  private persistToStorage(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.ring.slice(-MAX_RING_SIZE)));
    } catch {
      // Ignore quota errors in diagnostic ring persistence
    }
  }

  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // Never let subscriber errors break diagnostics
      }
    }
  }

  private scheduleFlush(): void {
    if (!isTauriRuntime()) return;
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushNow();
    }, 350);
  }

  async flushNow(): Promise<void> {
    if (!isTauriRuntime() || this.pendingFlush.length === 0) return;
    const batch = this.pendingFlush.splice(0, 50);
    try {
      await invoke<number>('append_diagnostic_logs', { entries: batch });
    } catch {
      // Never recurse or throw from diagnostic flush
    }
    if (this.pendingFlush.length > 0) {
      this.scheduleFlush();
    }
  }

  setActor(user: PublicUser | null): void {
    this.actor = user;
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  getAlertCount(): number {
    let count = 0;
    for (const item of this.ring) {
      if (item.level === 'MISMATCH' || item.level === 'ERROR') {
        count += 1;
      }
    }
    return count;
  }

  record(input: DiagnosticLogInput): DiagnosticLogRecord {
    const rec: DiagnosticLogRecord = {
      id: input.id ?? makeId('diag'),
      trace_id: input.trace_id || makeId('tr'),
      timestamp: input.timestamp ?? safeNowIso(),
      layer: input.layer,
      action: input.action,
      level: input.level,
      status_code: input.status_code,
      duration_ms: input.duration_ms ?? null,
      ui_route: input.ui_route ?? getCurrentRoute(),
      user_id: input.user_id ?? this.actor?.id ?? null,
      user_role: input.user_role ?? this.actor?.role ?? null,
      request_json: input.request_json ?? null,
      response_json: input.response_json ?? null,
      error_message: input.error_message ?? null,
      visual_expected: input.visual_expected ?? null,
      backend_actual: input.backend_actual ?? null,
    };

    this.ring.push(rec);
    if (this.ring.length > MAX_RING_SIZE) {
      this.ring = this.ring.slice(-MAX_RING_SIZE);
    }
    this.persistToStorage();

    if (isTauriRuntime()) {
      this.pendingFlush.push({
        id: rec.id,
        trace_id: rec.trace_id,
        timestamp: rec.timestamp,
        layer: rec.layer,
        action: rec.action,
        level: rec.level,
        status_code: rec.status_code,
        duration_ms: rec.duration_ms,
        ui_route: rec.ui_route,
        user_id: rec.user_id,
        user_role: rec.user_role,
        request_json: rec.request_json,
        response_json: rec.response_json,
        error_message: rec.error_message,
        visual_expected: rec.visual_expected,
        backend_actual: rec.backend_actual,
      });
      this.scheduleFlush();
    }

    this.emit();
    return rec;
  }

  private markRecentFailure(
    traceId: string,
    layer: DiagnosticLayer,
    action: string,
    statusCode: string,
    errorMessage: string,
    uiRoute: string,
  ): void {
    this.recentFailure = {
      trace_id: traceId,
      layer,
      action,
      status_code: statusCode,
      error_message: errorMessage,
      ui_route: uiRoute,
      at_ms: Date.now(),
    };
  }

  notifyUiToast(text: string, kind: 'success' | 'error' | 'info'): void {
    if (kind !== 'success' || !this.recentFailure) return;
    const now = Date.now();
    const currentRoute = getCurrentRoute();
    const recent = this.recentFailure;
    if (
      now - recent.at_ms <= TOAST_CORRELATION_WINDOW_MS &&
      recent.ui_route === currentRoute &&
      (recent.status_code === 'BACKEND_ERROR' ||
        recent.status_code === 'SILENT_FALLBACK' ||
        recent.status_code === 'IPC_ERROR')
    ) {
      this.recentFailure = null;
      this.record({
        trace_id: recent.trace_id,
        layer: recent.layer,
        action: `toast_correlation:${recent.action}`,
        level: 'MISMATCH',
        status_code: 'VISUAL_BACKEND_MISMATCH',
        ui_route: currentRoute,
        error_message: `UI menampilkan toast sukses ("${text}") padahal backend baru saja gagal/fallback (${recent.status_code}: ${recent.error_message})`,
        visual_expected: `Toast sukses ditampilkan ke pengguna: "${text}"`,
        backend_actual: `${recent.action} -> ${recent.status_code} (${recent.error_message})`,
      });
    }
  }

  getRecords(query?: DiagnosticLogQuery): DiagnosticLogRecord[] {
    let rows = [...this.ring].reverse();
    if (query?.level) {
      rows = rows.filter((r) => r.level === query.level);
    }
    if (query?.layer) {
      rows = rows.filter((r) => r.layer === query.layer);
    }
    if (query?.user_role) {
      rows = rows.filter((r) => r.user_role === query.user_role);
    }
    if (query?.status_code) {
      rows = rows.filter((r) => r.status_code === query.status_code);
    }
    if (typeof query?.min_duration_ms === 'number') {
      const minDur = query.min_duration_ms;
      rows = rows.filter((r) => (r.duration_ms ?? 0) >= minDur);
    }
    if (query?.search && query.search.trim()) {
      const q = query.search.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          r.action.toLowerCase().includes(q) ||
          r.trace_id.toLowerCase().includes(q) ||
          (r.error_message ?? '').toLowerCase().includes(q) ||
          (r.visual_expected ?? '').toLowerCase().includes(q) ||
          (r.backend_actual ?? '').toLowerCase().includes(q) ||
          (r.ui_route ?? '').toLowerCase().includes(q),
      );
    }
    const limit = query?.limit ?? 200;
    return rows.slice(0, Math.max(1, limit));
  }

  getSummary(outboxPending = 0, deadLetterCount = 0): DiagnosticSummary {
    let mismatch_count = 0;
    let error_count = 0;
    let warn_count = 0;
    let slow_count = 0;
    let durationSum = 0;
    let durationCount = 0;

    for (const r of this.ring) {
      if (r.level === 'MISMATCH') mismatch_count += 1;
      else if (r.level === 'ERROR') error_count += 1;
      else if (r.level === 'WARN') warn_count += 1;

      if (typeof r.duration_ms === 'number') {
        durationSum += r.duration_ms;
        durationCount += 1;
        if (r.duration_ms >= SLOW_OP_THRESHOLD_MS) slow_count += 1;
      }
    }

    return {
      total_count: this.ring.length,
      mismatch_count,
      error_count,
      warn_count,
      slow_count,
      avg_duration_ms: durationCount > 0 ? Math.round(durationSum / durationCount) : 0,
      outbox_pending: outboxPending,
      dead_letter_count: deadLetterCount,
    };
  }

  clear(): number {
    const count = this.ring.length;
    this.ring = [];
    this.pendingFlush = [];
    this.recentFailure = null;
    this.persistToStorage();
    this.emit();
    return count;
  }

  private verifyPostMutation(
    action: string,
    args: unknown[],
    res: unknown,
    traceId: string,
    uiRoute: string,
  ): void {
    try {
      if (action === 'createTransaction') {
        const req = args[0] as { items?: unknown[] } | undefined;
        const tx = res as Transaction | undefined;
        if (!tx || !tx.id) {
          this.record({
            trace_id: traceId,
            layer: 'TRANSPORT',
            action: `verify:${action}`,
            level: 'MISMATCH',
            status_code: 'VISUAL_BACKEND_MISMATCH',
            ui_route: uiRoute,
            visual_expected: 'Transaksi baru memiliki ID valid',
            backend_actual: 'Response tidak memiliki tx.id',
          });
          return;
        }
        if (Array.isArray(req?.items) && Array.isArray(tx.items) && tx.items.length !== req.items.length) {
          this.record({
            trace_id: traceId,
            layer: 'TRANSPORT',
            action: `verify:${action}`,
            level: 'MISMATCH',
            status_code: 'VISUAL_BACKEND_MISMATCH',
            ui_route: uiRoute,
            visual_expected: `Jumlah item transaksi = ${req.items.length}`,
            backend_actual: `Jumlah item tersimpan = ${tx.items.length}`,
          });
        }
      } else if (action === 'upsertProduct') {
        const input = args[0] as { name?: string; has_variants?: boolean } | undefined;
        const prod = res as Product | undefined;
        if (!prod || !prod.id) return;
        if (input?.has_variants && Array.isArray(prod.variants) && prod.variants.length > 0) {
          const variantSum = prod.variants.reduce((sum, v) => sum + Number(v.stock_qty ?? 0), 0);
          if (prod.track_stock && Math.abs(Number(prod.stock_qty) - variantSum) > 1e-6) {
            this.record({
              trace_id: traceId,
              layer: 'TRANSPORT',
              action: `verify:${action}`,
              level: 'MISMATCH',
              status_code: 'VISUAL_BACKEND_MISMATCH',
              ui_route: uiRoute,
              visual_expected: `stock_qty produk induk = jumlah stok varian (${variantSum})`,
              backend_actual: `prod.stock_qty = ${prod.stock_qty}, variantSum = ${variantSum}`,
            });
          }
        }
      } else if (action === 'adjustStock') {
        const input = args[0] as { product_id?: string; movement_type?: string } | undefined;
        const mov = res as StockMovement | undefined;
        if (mov && input && (mov.product_id !== input.product_id || mov.movement_type !== input.movement_type)) {
          this.record({
            trace_id: traceId,
            layer: 'TRANSPORT',
            action: `verify:${action}`,
            level: 'MISMATCH',
            status_code: 'VISUAL_BACKEND_MISMATCH',
            ui_route: uiRoute,
            visual_expected: `StockMovement(${input.product_id}, ${input.movement_type})`,
            backend_actual: `StockMovement(${mov.product_id}, ${mov.movement_type})`,
          });
        }
      } else if (action === 'addPartialPayment') {
        const txId = args[0] as string;
        const tx = res as Transaction | undefined;
        if (tx && (tx.id !== txId || (tx.status !== 'PARTIAL' && tx.status !== 'COMPLETED'))) {
          this.record({
            trace_id: traceId,
            layer: 'TRANSPORT',
            action: `verify:${action}`,
            level: 'MISMATCH',
            status_code: 'VISUAL_BACKEND_MISMATCH',
            ui_route: uiRoute,
            visual_expected: `Transaksi ${txId} berstatus PARTIAL atau COMPLETED`,
            backend_actual: `id=${tx.id}, status=${tx.status}`,
          });
        }
      } else if (action === 'cancelTransaction') {
        const txId = args[0] as string;
        const tx = res as Transaction | undefined;
        if (!tx || tx.id !== txId || tx.status !== 'CANCELLED') {
          this.record({
            trace_id: traceId,
            layer: 'TRANSPORT',
            action: `verify:${action}`,
            level: 'MISMATCH',
            status_code: 'VISUAL_BACKEND_MISMATCH',
            ui_route: uiRoute,
            visual_expected: `Transaksi ${txId} berstatus CANCELLED`,
            backend_actual: tx ? `id=${tx.id}, status=${tx.status}` : 'null',
          });
        }
      }
    } catch {
      // Never break transport flow from verifier
    }
  }

  createInstrumentedTransport(base: PosTransport): PosTransport {
    const self = this;
    return new Proxy(base, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function' || typeof prop !== 'string') {
          return value;
        }
        if (SKIPPED_TRANSPORT_METHODS.has(prop)) {
          return value.bind(target);
        }

        return async (...args: unknown[]) => {
          const traceId = makeId('tr');
          const uiRoute = getCurrentRoute();
          const startedAt = performance.now();
          const reqJson = safeJsonStringify(args.length <= 1 ? args[0] : args);

          try {
            const res = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            const durationMs = Math.round(performance.now() - startedAt);
            const isSlow = durationMs >= SLOW_OP_THRESHOLD_MS;

            self.record({
              trace_id: traceId,
              layer: 'TRANSPORT',
              action: prop,
              level: isSlow ? 'WARN' : 'INFO',
              status_code: isSlow ? 'SLOW_OP' : 'OK',
              duration_ms: durationMs,
              ui_route: uiRoute,
              request_json: reqJson,
              response_json: safeJsonStringify(summarizeResponse(prop, res)),
            });

            self.verifyPostMutation(prop, args, res, traceId, uiRoute);
            return res;
          } catch (err) {
            const durationMs = Math.round(performance.now() - startedAt);
            const errMsg = errorMessageOf(err);
            self.markRecentFailure(traceId, 'TRANSPORT', prop, 'BACKEND_ERROR', errMsg, uiRoute);
            self.record({
              trace_id: traceId,
              layer: 'TRANSPORT',
              action: prop,
              level: 'ERROR',
              status_code: 'BACKEND_ERROR',
              duration_ms: durationMs,
              ui_route: uiRoute,
              request_json: reqJson,
              error_message: errMsg,
            });
            throw err;
          }
        };
      },
    });
  }

  async tracedInvoke<T>(
    cmd: string,
    args?: Record<string, unknown>,
    opts?: { layer?: DiagnosticLayer; fallbackOnError?: boolean },
  ): Promise<T> {
    const traceId = makeId('ipc');
    const uiRoute = getCurrentRoute();
    const layer = opts?.layer ?? 'IPC_ENTERPRISE';
    const startedAt = performance.now();
    const reqJson = safeJsonStringify(args);

    try {
      const res = await invoke<T>(cmd, args);
      const durationMs = Math.round(performance.now() - startedAt);
      const isSlow = durationMs >= SLOW_OP_THRESHOLD_MS;
      this.record({
        trace_id: traceId,
        layer,
        action: cmd,
        level: isSlow ? 'WARN' : 'INFO',
        status_code: isSlow ? 'SLOW_OP' : 'OK',
        duration_ms: durationMs,
        ui_route: uiRoute,
        request_json: reqJson,
        response_json: safeJsonStringify(summarizeResponse(cmd, res)),
      });
      return res;
    } catch (err) {
      const durationMs = Math.round(performance.now() - startedAt);
      const errMsg = errorMessageOf(err);
      const level: DiagnosticLevel = opts?.fallbackOnError ? 'WARN' : 'ERROR';
      const statusCode = opts?.fallbackOnError ? 'SILENT_FALLBACK' : 'IPC_ERROR';

      this.markRecentFailure(traceId, layer, cmd, statusCode, errMsg, uiRoute);
      this.record({
        trace_id: traceId,
        layer,
        action: cmd,
        level,
        status_code: statusCode,
        duration_ms: durationMs,
        ui_route: uiRoute,
        request_json: reqJson,
        error_message: errMsg,
      });
      throw err;
    }
  }

  traceNativeBridge<T>(methodName: string, args: unknown, fn: () => T): T {
    const traceId = makeId('nat');
    const uiRoute = getCurrentRoute();
    const startedAt = performance.now();
    const reqJson = safeJsonStringify(args);

    try {
      const res = fn();
      const durationMs = Math.round(performance.now() - startedAt);
      const isFalse = res === false;
      const isErrString = typeof res === 'string' && res.startsWith('ERROR');

      if (isFalse || isErrString) {
        const errMsg = isErrString ? String(res) : `Native bridge ${methodName} returned false`;
        this.markRecentFailure(traceId, 'HARDWARE', methodName, 'SILENT_FALLBACK', errMsg, uiRoute);
        this.record({
          trace_id: traceId,
          layer: 'HARDWARE',
          action: `AriscaNative.${methodName}`,
          level: 'ERROR',
          status_code: 'SILENT_FALLBACK',
          duration_ms: durationMs,
          ui_route: uiRoute,
          request_json: reqJson,
          response_json: safeJsonStringify(res),
          error_message: errMsg,
        });
      } else {
        this.record({
          trace_id: traceId,
          layer: 'HARDWARE',
          action: `AriscaNative.${methodName}`,
          level: 'INFO',
          status_code: 'OK',
          duration_ms: durationMs,
          ui_route: uiRoute,
          request_json: reqJson,
          response_json: safeJsonStringify(res),
        });
      }
      return res;
    } catch (err) {
      const durationMs = Math.round(performance.now() - startedAt);
      const errMsg = errorMessageOf(err);
      this.markRecentFailure(traceId, 'HARDWARE', methodName, 'BACKEND_ERROR', errMsg, uiRoute);
      this.record({
        trace_id: traceId,
        layer: 'HARDWARE',
        action: `AriscaNative.${methodName}`,
        level: 'ERROR',
        status_code: 'NATIVE_BRIDGE_ERROR',
        duration_ms: durationMs,
        ui_route: uiRoute,
        request_json: reqJson,
        error_message: errMsg,
      });
      throw err;
    }
  }

  recordReactCrash(error: Error, componentStack?: string | null): void {
    this.record({
      trace_id: makeId('crash'),
      layer: 'UI_RUNTIME',
      action: 'ReactErrorBoundary',
      level: 'ERROR',
      status_code: 'REACT_CRASH',
      error_message: error.message || String(error),
      response_json: safeJsonStringify({
        name: error.name,
        stack: error.stack,
        componentStack: componentStack ?? null,
      }),
    });
  }

  installGlobalDiagnosticTraps(): void {
    if (this.trapsInstalled || typeof window === 'undefined') return;
    this.trapsInstalled = true;

    window.addEventListener('error', (event) => {
      this.record({
        trace_id: makeId('winerr'),
        layer: 'UI_RUNTIME',
        action: 'window.onerror',
        level: 'ERROR',
        status_code: 'UNCAUGHT_ERROR',
        error_message: event.message || errorMessageOf(event.error),
        response_json: safeJsonStringify({
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno,
        }),
      });
    });

    window.addEventListener('unhandledrejection', (event) => {
      this.record({
        trace_id: makeId('rej'),
        layer: 'UI_RUNTIME',
        action: 'window.unhandledrejection',
        level: 'ERROR',
        status_code: 'UNHANDLED_REJECTION',
        error_message: errorMessageOf(event.reason),
      });
    });
  }
}

export const logCenter = new DiagnosticLogCenter();
