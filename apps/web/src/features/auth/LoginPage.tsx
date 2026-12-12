import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, User } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import { taxApi } from '../../services/tax/taxEngine';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import { formatRoleLabel } from '../../utils/format';

const _metaEnv = (import.meta as unknown as { env?: { DEV?: boolean; VITE_DEMO_MODE?: string } }).env;
const SHOW_DEV_QUICK_SWITCHER = Boolean(_metaEnv?.DEV && _metaEnv?.VITE_DEMO_MODE === 'true');

export function LoginPage() {
  const [tab, setTab] = useState<'password' | 'pin'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const {
    resetSession,
    setUser,
    resetNavHistory,
    refreshDashboard,
    checkDefaultOwnerWarning,
    showToast,
  } = usePosStore();
  const navigate = useNavigate();

  const finishLogin = async (loginPromise: Promise<Awaited<ReturnType<typeof posApi.loginPassword>>>) => {
    setError(null);
    setLoading(true);
    try {
      const user = await loginPromise;
      const targetHome =
        user.role === 'DEV'
          ? '/logs'
          : user.role === 'KASIR'
            ? '/cashier'
            : user.role === 'ADMIN_STOK'
              ? '/stock'
              : user.role === 'ADMIN_KEUANGAN'
                ? '/reports'
                : '/';
      resetSession();
      resetNavHistory(targetHome);
      setUser(user);
      await Promise.all([
        enterpriseApi.hydrateFromSqlite(),
        taxApi.hydrateFromSqlite(),
        refreshDashboard(),
        checkDefaultOwnerWarning(),
      ]);
      showToast(`Selamat datang, ${user.full_name} (${formatRoleLabel(user.role)})`);
      navigate(targetHome, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke aplikasi');
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Masukkan nama akun dan kata sandi');
      return;
    }
    void finishLogin(posApi.loginPassword(username, password));
  };

  const handlePinPress = (digit: string) => {
    if (loading) return;
    const next = (pin + digit).slice(0, 6);
    setPin(next);
    if (next.length === 6) {
      void finishLogin(posApi.loginPin(next)).then(() => setPin(''));
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#F4F6F8] sm:items-center sm:justify-center sm:p-4">
      <div className="flex w-full flex-1 flex-col bg-white sm:max-w-md sm:flex-none sm:overflow-hidden sm:rounded-3xl sm:shadow-xl">
        <div className="kasmini-header-curve px-6 pb-6 pt-6 text-center text-white sm:pb-7 sm:pt-8">
          <div className="mx-auto mb-2.5 inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3.5 py-1 text-xs font-extrabold tracking-wider">
            <span>ARISCA</span>
            <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-[#134E3E]">POS</span>
          </div>
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">TOKO PLASTIK ARISCA</h1>
          <p className="mt-1 text-xs text-white/85">
            Aplikasi Kasir &amp; Pembukuan Toko • Tetap Jalan Tanpa Internet
          </p>
        </div>

        <div className="flex-1 p-5 sm:p-6">
          <div className="mb-5 grid grid-cols-2 rounded-full bg-[#F2F4F5] p-1">
            <button
              type="button"
              onClick={() => {
                setTab('password');
                setError(null);
              }}
              className={`rounded-full py-2 text-xs font-bold transition ${
                tab === 'password' ? 'bg-[#134E3E] text-white shadow' : 'text-gray-600'
              }`}
            >
              Nama Akun &amp; Sandi
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('pin');
                setError(null);
              }}
              className={`rounded-full py-2 text-xs font-bold transition ${
                tab === 'pin' ? 'bg-[#134E3E] text-white shadow' : 'text-gray-600'
              }`}
            >
              PIN Cepat 6 Angka
            </button>
          </div>

          {error && (
            <div role="alert" className="mb-4 rounded-xl bg-[#FEE2E2] px-4 py-2.5 text-xs font-semibold text-[#E5484D]">
              {error}
            </div>
          )}

          {tab === 'password' ? (
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              <div>
                <label htmlFor="login-username" className="mb-1.5 block text-xs font-bold text-gray-700">
                  Nama Akun (Username)
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    required
                    placeholder="Masukkan username staf"
                    autoComplete="username"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="kasmini-input pl-10"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="login-password" className="mb-1.5 block text-xs font-bold text-gray-700">
                  Kata Sandi (Password)
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    placeholder="Masukkan kata sandi"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="kasmini-input pl-10 pr-11"
                  />
                  <button
                    type="button"
                    aria-pressed={showPassword}
                    aria-label={showPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-gray-500 hover:bg-gray-200/70"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-full bg-[#134E3E] py-3.5 text-sm font-bold text-white shadow-md hover:bg-[#0E3B2F] disabled:opacity-60"
              >
                {loading ? 'Sedang Masuk...' : 'Masuk ke Toko'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex justify-center gap-3 py-2" aria-label="Indikator PIN">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <span
                    key={idx}
                    className={`h-4 w-4 rounded-full border-2 ${
                      idx < pin.length ? 'border-[#134E3E] bg-[#134E3E]' : 'border-gray-300 bg-gray-100'
                    }`}
                  />
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((key) => (
                  <button
                    key={key}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      if (key === 'C') setPin('');
                      else if (key === '⌫') setPin((p) => p.slice(0, -1));
                      else handlePinPress(key);
                    }}
                    className="rounded-xl bg-[#F2F4F5] py-3.5 text-lg font-bold text-gray-800 hover:bg-[#E6F4EF] hover:text-[#134E3E] active:scale-95"
                  >
                    {key}
                  </button>
                ))}
              </div>
            </div>
          )}

          {SHOW_DEV_QUICK_SWITCHER ? (
            <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5">
              <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">
                <ShieldCheck className="h-3.5 w-3.5" />
                Mode Pengembangan (Demo Quick Login)
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void finishLogin(posApi.loginPassword('owner', 'owner123'))}
                  className="flex flex-col items-start rounded-xl bg-white p-2.5 text-left shadow-xs hover:ring-2 hover:ring-[#134E3E]"
                >
                  <span className="text-xs font-bold text-[#134E3E]">Pemilik Toko</span>
                  <span className="text-[10px] text-gray-500">Akses Penuh</span>
                </button>
                <button
                  type="button"
                  onClick={() => void finishLogin(posApi.loginPassword('kasir', 'kasir123'))}
                  className="flex flex-col items-start rounded-xl bg-white p-2.5 text-left shadow-xs hover:ring-2 hover:ring-[#134E3E]"
                >
                  <span className="text-xs font-bold text-[#1F7A5A]">Kasir Toko</span>
                  <span className="text-[10px] text-gray-500">Melayani Jualan</span>
                </button>
                <button
                  type="button"
                  onClick={() => void finishLogin(posApi.loginPassword('dev', 'dev12345'))}
                  className="col-span-2 flex flex-col items-start rounded-xl bg-white p-2.5 text-left shadow-xs hover:ring-2 hover:ring-violet-600"
                >
                  <span className="text-xs font-bold text-violet-700">Developer / Diagnostik</span>
                  <span className="text-[10px] text-gray-500">Log Center &amp; Self-Test (DEV)</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-6 rounded-2xl bg-[#F4F6F8] p-3.5 text-xs text-gray-600">
              <p className="flex items-center gap-1.5 font-bold text-[#134E3E]">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#1F7A5A]" />
                Akses Terproteksi 4 Peran Toko
              </p>
              <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-gray-500">
                <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Masuk menggunakan Username &amp; Sandi atau PIN 6 angka staf Anda. Hubungi Pemilik Toko jika lupa kata sandi.
                </span>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
