import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Play,
  Radio,
  RefreshCw,
  Search,
  ServerCrash,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ModalDialog } from '../../components/ModalDialog';
import { logCenter } from '../../services/diagnostics/logCenter';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type {
  BackendHealthReport,
  DiagnosticLayer,
  DiagnosticLogQuery,
  DiagnosticLogRecord,
  DiagnosticSummary,
} from '../../types/pos';
import { downloadTextFile, formatTimeId } from '../../utils/format';

type QuickFilter = 'ALL' | 'MISMATCH' | 'ERROR' | 'SLOW';

const LAYER_OPTIONS: Array<{ value: '' | DiagnosticLayer; label: string }> = [
  { value: '', label: 'Semua Layer' },
  { value: 'TRANSPORT', label: 'TRANSPORT' },
  { value: 'IPC_ENTERPRISE', label: 'IPC_ENTERPRISE' },
  { value: 'IPC_TAX', label: 'IPC_TAX' },
  { value: 'HARDWARE', label: 'HARDWARE' },
  { value: 'UI_RUNTIME', label: 'UI_RUNTIME' },
  { value: 'HEALTH_CHECK', label: 'HEALTH_CHECK' },
];

const ROLE_OPTIONS = [
  { value: '', label: 'Semua Role' },
  { value: 'DEV', label: 'DEV' },
  { value: 'OWNER', label: 'OWNER' },
  { value: 'MANAGER', label: 'MANAGER' },
  { value: 'KASIR', label: 'KASIR' },
  { value: 'ADMIN_STOK', label: 'ADMIN_STOK' },
  { value: 'ADMIN_KEUANGAN', label: 'ADMIN_KEUANGAN' },
];

function prettyJson(raw: string | null): string {
  if (!raw) return '-';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function levelBadgeClass(level: string): string {
  switch (level) {
    case 'MISMATCH':
      return 'bg-rose-100 text-rose-800 border-rose-200';
    case 'ERROR':
      return 'bg-red-100 text-red-700 border-red-200';
    case 'WARN':
      return 'bg-amber-100 text-amber-800 border-amber-200';
    default:
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  }
}

export function LogCenterPage() {
  const showToast = usePosStore((s) => s.showToast);

  const [logs, setLogs] = useState<DiagnosticLogRecord[]>([]);
  const [summary, setSummary] = useState<DiagnosticSummary>({
    total_count: 0,
    mismatch_count: 0,
    error_count: 0,
    warn_count: 0,
    slow_count: 0,
    avg_duration_ms: 0,
    outbox_pending: 0,
    dead_letter_count: 0,
  });
  const [healthReport, setHealthReport] = useState<BackendHealthReport | null>(null);
  const [runningHealth, setRunningHealth] = useState(false);
  const [loading, setLoading] = useState(false);
  const [liveStream, setLiveStream] = useState(true);

  const [quickFilter, setQuickFilter] = useState<QuickFilter>('ALL');
  const [layerFilter, setLayerFilter] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [search, setSearch] = useState('');

  const [selectedLog, setSelectedLog] = useState<DiagnosticLogRecord | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const query = useMemo<DiagnosticLogQuery>(() => {
    const q: DiagnosticLogQuery = { limit: 250 };
    if (quickFilter === 'MISMATCH') q.level = 'MISMATCH';
    else if (quickFilter === 'ERROR') q.level = 'ERROR';
    else if (quickFilter === 'SLOW') q.min_duration_ms = 500;
    if (layerFilter) q.layer = layerFilter;
    if (roleFilter) q.user_role = roleFilter;
    if (search.trim()) q.search = search.trim();
    return q;
  }, [quickFilter, layerFilter, roleFilter, search]);

  const loadDiagnostics = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [rows, sum] = await Promise.all([
          posApi.listDiagnosticLogs(query),
          posApi.getDiagnosticSummary(),
        ]);
        setLogs(rows);
        setSummary(sum);
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : 'Gagal memuat log diagnostik', 'error');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [query, showToast],
  );

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics]);

  useEffect(() => {
    if (!liveStream) return;
    const unsub = logCenter.subscribe(() => {
      void loadDiagnostics(true);
    });
    return () => unsub();
  }, [liveStream, loadDiagnostics]);

  const handleRunHealthCheck = async () => {
    setRunningHealth(true);
    try {
      const report = await posApi.runBackendHealthCheck();
      setHealthReport(report);
      await loadDiagnostics(true);
      showToast(
        `Self-Test Backend selesai (${report.overall_status})`,
        report.overall_status === 'FAIL' ? 'error' : 'info',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menjalankan self-test', 'error');
    } finally {
      setRunningHealth(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      await posApi.clearDiagnosticLogs();
      await loadDiagnostics(true);
      showToast('Log diagnostik berhasil dibersihkan', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membersihkan log', 'error');
    }
  };

  const handleExportBundle = () => {
    const bundle = {
      exported_at: new Date().toISOString(),
      transport_mode: posApi.mode,
      summary,
      health_report: healthReport,
      logs,
    };
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    downloadTextFile(
      `arisca-diagnostics-${stamp}.json`,
      JSON.stringify(bundle, null, 2),
      'application/json;charset=utf-8;',
    );
    showToast(`Paket diagnostik (${logs.length} log) diekspor`);
  };

  const handleCopyJson = async (record: DiagnosticLogRecord) => {
    const text = JSON.stringify(record, null, 2);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        setCopiedId(record.id);
        setTimeout(() => setCopiedId(null), 1600);
        showToast('JSON log disalin ke clipboard');
      }
    } catch {
      showToast('Gagal menyalin JSON', 'error');
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-3xl bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-extrabold text-violet-800">
              DEV ONLY
            </span>
            <h1 className="text-xl font-extrabold text-gray-900">Pusat Log &amp; Diagnostik (DEV)</h1>
          </div>
          <p className="mt-1 text-xs text-gray-500">
            Telemetri runtime, detektor ketidakcocokan visual-vs-backend, &amp; self-test integritas SQLite/offline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLiveStream((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold transition ${
              liveStream
                ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                : 'bg-gray-100 text-gray-600'
            }`}
          >
            <Radio className={`h-3.5 w-3.5 ${liveStream ? 'animate-pulse' : ''}`} />
            {liveStream ? 'Live Stream ON' : 'Live Stream OFF'}
          </button>

          <button
            type="button"
            onClick={() => void loadDiagnostics()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#F2F4F5] px-3.5 py-2 text-xs font-bold text-gray-700 hover:bg-gray-200 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={handleExportBundle}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0E3B2F]"
          >
            <Download className="h-3.5 w-3.5" />
            Ekspor Paket Diagnostik
          </button>

          <button
            type="button"
            onClick={() => void handleClearLogs()}
            className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Bersihkan Log
          </button>
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-gray-500">
            <span>Total Aktivitas</span>
            <Activity className="h-4 w-4 text-[#134E3E]" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-gray-900">{summary.total_count}</p>
          <p className="mt-0.5 text-[11px] text-gray-500">
            Rata-rata {summary.avg_duration_ms} ms • {summary.slow_count} lambat
          </p>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-gray-500">
            <span>Visual OK / Backend Cacat</span>
            <AlertTriangle className="h-4 w-4 text-rose-600" />
          </div>
          <p className={`mt-2 text-2xl font-extrabold ${summary.mismatch_count > 0 ? 'text-rose-600' : 'text-gray-900'}`}>
            {summary.mismatch_count}
          </p>
          <p className="mt-0.5 text-[11px] text-gray-500">Korelasi toast &amp; post-mutasi</p>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-gray-500">
            <span>Error Backend &amp; UI</span>
            <AlertOctagon className="h-4 w-4 text-red-600" />
          </div>
          <p className={`mt-2 text-2xl font-extrabold ${summary.error_count > 0 ? 'text-red-600' : 'text-gray-900'}`}>
            {summary.error_count}
          </p>
          <p className="mt-0.5 text-[11px] text-gray-500">{summary.warn_count} peringatan / fallback</p>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-gray-500">
            <span>Outbox / DLQ</span>
            <ServerCrash className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-gray-900">
            {summary.outbox_pending} / {summary.dead_letter_count}
          </p>
          <p className="mt-0.5 text-[11px] text-gray-500">Antrean sinkronisasi &amp; dead-letter</p>
        </div>
      </div>

      {/* 1-Click Backend Self-Test Panel */}
      <div className="rounded-3xl bg-white p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-extrabold text-gray-900">Backend Self-Test (8 Pemeriksaan Integritas)</h2>
            <p className="text-xs text-gray-500">
              Menguji paritas stok varian, integritas transaksi, shift, outbox, dan persistence layer.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleRunHealthCheck()}
            disabled={runningHealth}
            className="inline-flex items-center gap-2 rounded-full bg-[#134E3E] px-4 py-2 text-xs font-extrabold text-white hover:bg-[#0E3B2F] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {runningHealth ? 'Menjalankan...' : 'Jalankan Self-Test Backend'}
          </button>
        </div>

        {healthReport && (
          <div className="mt-4 space-y-3">
            <div className="flex items-center justify-between rounded-2xl bg-[#F4F6F8] px-4 py-2.5 text-xs">
              <span className="font-bold text-gray-700">
                Status Keseluruhan:{' '}
                <span
                  className={
                    healthReport.overall_status === 'PASS'
                      ? 'text-emerald-700'
                      : healthReport.overall_status === 'WARN'
                        ? 'text-amber-700'
                        : 'text-red-700'
                  }
                >
                  {healthReport.overall_status}
                </span>
              </span>
              <span className="text-gray-500">Dicek pada {formatTimeId(healthReport.checked_at)}</span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-4">
              {healthReport.checks.map((chk) => (
                <div key={chk.name} className="rounded-2xl border border-gray-100 bg-gray-50/70 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-bold text-gray-900">{chk.name}</span>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                        chk.status === 'PASS'
                          ? 'bg-emerald-100 text-emerald-800'
                          : chk.status === 'WARN'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {chk.status === 'PASS' && <CheckCircle2 className="h-3 w-3" />}
                      {chk.status}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-gray-600">{chk.detail}</p>
                  <p className="mt-1 font-mono text-[10px] text-gray-400">{chk.duration_ms} ms</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col gap-3 rounded-3xl bg-white p-4 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'ALL', label: 'Semua' },
              { id: 'MISMATCH', label: 'Visual OK / Backend Cacat' },
              { id: 'ERROR', label: 'Error' },
              { id: 'SLOW', label: 'Lambat >=500ms' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setQuickFilter(f.id)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                quickFilter === f.id
                  ? 'bg-[#134E3E] text-white'
                  : 'bg-[#F2F4F5] text-gray-600 hover:bg-gray-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter Layer"
            value={layerFilter}
            onChange={(e) => setLayerFilter(e.target.value)}
            className="rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700"
          >
            {LAYER_OPTIONS.map((opt) => (
              <option key={opt.label} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter Role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700"
          >
            {ROLE_OPTIONS.map((opt) => (
              <option key={opt.label} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="relative flex-1 sm:w-56 sm:flex-none">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari action, trace_id, error..."
              className="w-full rounded-xl border border-gray-200 bg-white py-1.5 pl-8 pr-3 text-xs text-gray-800 placeholder:text-gray-400 focus:border-[#134E3E] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Log List */}
      <div className="overflow-hidden rounded-3xl bg-white shadow-xs">
        {logs.length === 0 ? (
          <div className="p-10 text-center text-xs text-gray-500">
            Belum ada catatan log yang sesuai filter.
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {logs.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={() => setSelectedLog(row)}
                className="flex w-full flex-col gap-1.5 px-4 py-3 text-left transition hover:bg-[#F8FAFB] sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${levelBadgeClass(
                        row.level,
                      )}`}
                    >
                      {row.level}
                    </span>
                    <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-[10px] font-bold text-gray-700">
                      {row.layer}
                    </span>
                    <span className="truncate font-mono text-xs font-bold text-gray-900">
                      {row.action}
                    </span>
                    <span className="font-mono text-[10px] text-gray-400">{row.status_code}</span>
                  </div>
                  {row.error_message && (
                    <p className="truncate text-xs font-medium text-red-700">{row.error_message}</p>
                  )}
                  {!row.error_message && row.visual_expected && (
                    <p className="truncate text-xs text-rose-700">
                      Expected: {row.visual_expected} | Actual: {row.backend_actual}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3 text-[11px] text-gray-500">
                  {row.user_role && (
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 font-semibold text-gray-700">
                      {row.user_role}
                    </span>
                  )}
                  <span className="font-mono">{row.ui_route ?? '/'}</span>
                  {typeof row.duration_ms === 'number' && (
                    <span
                      className={`font-mono font-bold ${
                        row.duration_ms >= 500 ? 'text-amber-700' : 'text-gray-600'
                      }`}
                    >
                      {row.duration_ms}ms
                    </span>
                  )}
                  <span className="font-mono text-gray-400">{formatTimeId(row.timestamp)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Log Detail Modal */}
      <ModalDialog
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title={selectedLog ? `Detail Trace: ${selectedLog.action}` : 'Detail Trace'}
        size="xl"
      >
        {selectedLog && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#F4F6F8] p-3">
              <div className="space-y-0.5">
                <p className="font-mono text-[11px] text-gray-500">trace_id: {selectedLog.trace_id}</p>
                <p className="font-bold text-gray-900">
                  {selectedLog.layer} • {selectedLog.status_code} • {selectedLog.duration_ms ?? 0}ms
                </p>
                <p className="text-[11px] text-gray-500">
                  Route: {selectedLog.ui_route ?? '-'} • Role: {selectedLog.user_role ?? '-'} •{' '}
                  {selectedLog.timestamp}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyJson(selectedLog)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#0E3B2F]"
              >
                <Copy className="h-3.5 w-3.5" />
                {copiedId === selectedLog.id ? 'Tersalin!' : 'Copy JSON'}
              </button>
            </div>

            {(selectedLog.error_message || selectedLog.visual_expected || selectedLog.backend_actual) && (
              <div className="space-y-1.5 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-rose-900">
                <p className="font-extrabold">Diagnosis Anomali</p>
                {selectedLog.error_message && (
                  <p>
                    <span className="font-bold">Error:</span> {selectedLog.error_message}
                  </p>
                )}
                {selectedLog.visual_expected && (
                  <p>
                    <span className="font-bold">Visual Expected:</span> {selectedLog.visual_expected}
                  </p>
                )}
                {selectedLog.backend_actual && (
                  <p>
                    <span className="font-bold">Backend Actual:</span> {selectedLog.backend_actual}
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <p className="mb-1 font-bold text-gray-700">request_json</p>
                <pre className="max-h-64 overflow-auto rounded-2xl bg-gray-900 p-3 font-mono text-[11px] text-emerald-200">
                  {prettyJson(selectedLog.request_json)}
                </pre>
              </div>
              <div>
                <p className="mb-1 font-bold text-gray-700">response_json</p>
                <pre className="max-h-64 overflow-auto rounded-2xl bg-gray-900 p-3 font-mono text-[11px] text-sky-200">
                  {prettyJson(selectedLog.response_json)}
                </pre>
              </div>
            </div>
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
