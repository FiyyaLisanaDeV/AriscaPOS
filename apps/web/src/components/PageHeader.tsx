import { ArrowLeft, Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { usePosStore } from '../stores/usePosStore';

interface PageHeaderProps {
  title: string;
  backTo?: string;
  onBack?: () => void;
  rightAction?: ReactNode;
  bottomSlot?: ReactNode;
  curved?: boolean;
}

export function PageHeader({
  title,
  backTo,
  onBack,
  rightAction,
  bottomSlot,
  curved = true,
}: PageHeaderProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const role = usePosStore((s) => s.user?.role);
  const navHistory = usePosStore((s) => s.navHistory);
  const popPreviousRoute = usePosStore((s) => s.popPreviousRoute);
  const setMobileDrawerOpen = usePosStore((s) => s.setMobileDrawerOpen);

  const defaultHome =
    role === 'KASIR'
      ? '/cashier'
      : role === 'ADMIN_STOK'
        ? '/stock'
        : role === 'ADMIN_KEUANGAN'
          ? '/reports'
          : '/';

  const isRoleRoot = !onBack && !backTo && location.pathname === defaultHome;

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    const hasPreviousDistinct = navHistory.some((p) => p !== location.pathname);
    if (hasPreviousDistinct) {
      const prevTarget = popPreviousRoute(location.pathname, backTo ?? defaultHome);
      navigate(prevTarget, { replace: true });
      return;
    }
    navigate(backTo ?? defaultHome, { replace: true });
  };

  return (
    <header
      className={`text-white ${curved ? 'kasmini-header-curve pb-3.5' : 'bg-[#134E3E] pb-3'} pt-2.5 px-3.5 sm:px-4 sticky top-0 z-20`}
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isRoleRoot ? (
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Buka menu navigasi"
              title="Buka menu navigasi"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-white/15 transition md:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleBack}
              aria-label="Kembali ke halaman sebelumnya"
              title="Kembali ke halaman sebelumnya"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-white/15 transition"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <h1 className="truncate text-base font-bold tracking-tight sm:text-lg">{title}</h1>
        </div>
        {rightAction && <div className="shrink-0">{rightAction}</div>}
      </div>
      {bottomSlot && <div className="mx-auto mt-2.5 max-w-6xl">{bottomSlot}</div>}
    </header>
  );
}
