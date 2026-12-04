import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';

type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'sm:w-[min(92vw,440px)]',
  md: 'sm:w-[min(94vw,540px)]',
  lg: 'sm:w-[min(94vw,640px)]',
  xl: 'sm:w-[min(95vw,740px)]',
};

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  size?: ModalSize;
  maxWidthClass?: string;
}

/**
 * Accessible native <dialog> modal following Material Design 3 Adaptive Guidelines:
 * - Compact Android Phones (< 640px): renders as a thumb-friendly Bottom Sheet anchored to the bottom with drag handle
 * - Tablet & Desktop (>= 640px): renders as a centered dialog with semantic sizing ('sm' | 'md' | 'lg' | 'xl')
 * - Uses native showModal() for top-layer promotion, inert background, focus return, and Esc/Back dismissal
 */
export function ModalDialog({
  open,
  onClose,
  title,
  children,
  size = 'md',
  maxWidthClass,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      const target = el.querySelector<HTMLElement>('[data-autofocus="true"], [autofocus]');
      if (target) {
        requestAnimationFrame(() => {
          target.focus();
          if (target instanceof HTMLInputElement && target.dataset.selectOnFocus === 'true') {
            target.select();
          }
        });
      }
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  const isOutside = (e: React.PointerEvent<HTMLDialogElement>) => {
    const el = ref.current;
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const widthClass = maxWidthClass ? `sm:${maxWidthClass}` : SIZE_CLASSES[size];

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={(e) => {
        pressedOutsideRef.current = isOutside(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isOutside(e)) {
          onClose();
        }
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="adaptive-sheet bg-transparent p-0"
    >
      <div
        className={`w-full ${widthClass} max-h-[90dvh] flex flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl ring-1 ring-black/5 sm:rounded-2xl`}
      >
        <div className="shrink-0 bg-[#134E3E] px-4 pb-3.5 pt-2.5 text-white sm:px-6 sm:py-4">
          {/* M3 Bottom Sheet Drag Handle Indicator (Mobile only) */}
          <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-white/30 sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <h1 id={titleId} className="truncate text-base font-extrabold leading-snug tracking-tight sm:text-[17px]">
              {title}
            </h1>
            <button
              type="button"
              tabIndex={-1}
              onClick={onClose}
              aria-label="Tutup dialog"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-white/15 transition"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className="overflow-y-auto px-4 py-4 text-sm leading-relaxed text-gray-800 sm:px-6 sm:py-5">
          {children}
        </div>
      </div>
    </dialog>
  );
}
