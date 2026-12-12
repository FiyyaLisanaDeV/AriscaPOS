import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { logCenter } from '../services/diagnostics/logCenter';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Terjadi kesalahan tampilan yang tidak terduga.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Arisca POS ErrorBoundary]', error, info.componentStack);
    logCenter.recordReactCrash(error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-[#F4F6F8] p-5">
          <div className="w-full max-w-md space-y-4 rounded-3xl bg-white p-6 text-center shadow-xl">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-50 text-[#E5484D]">
              <AlertTriangle className="h-7 w-7" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold text-gray-900">Terjadi Kendala Sementara</h1>
              <p className="mt-1 text-xs leading-relaxed text-gray-600">
                Data transaksi toko Anda tetap aman tersimpan di database lokal. Silakan muat ulang aplikasi untuk melanjutkan.
              </p>
              {this.state.message && (
                <p className="mt-2 rounded-xl bg-gray-100 px-3 py-2 font-mono text-[11px] text-gray-600">
                  {this.state.message}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white shadow-md hover:bg-[#0E3B2F]"
            >
              <RotateCcw className="h-4 w-4" /> Muat Ulang Arisca POS
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
