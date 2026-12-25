import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { useAppStore, type ToastItem } from '../store/useAppStore';

const STYLES: Record<ToastItem['kind'], string> = {
  wicket: 'bg-[#dc2626] text-white border-white/55',
  six: 'bg-[#0284c7] text-white border-white/55',
  four: 'bg-[#f59e0b] text-[#0b1912] border-black/20',
  milestone: 'bg-[#0c1f17] text-[#ffd166] border-[#ffd166]',
};

function LowerThirdToast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const t = window.setTimeout(() => onDismiss(toast.id), 3000);
    return () => clearTimeout(t);
  }, [toast.id, onDismiss]);

  return (
    <motion.button
      type="button"
      layout
      onClick={() => onDismiss(toast.id)}
      initial={{ opacity: 0, y: 14, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.95 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      style={{ textShadow: 'none' }}
      className={`pointer-events-auto rounded-full border-2 px-6 py-1.5 font-display text-2xl font-black uppercase tracking-[0.12em] shadow-2xl will-change-transform ${STYLES[toast.kind]}`}
      role="status"
      aria-live="polite"
      title="Tap to dismiss"
    >
      {toast.label}
    </motion.button>
  );
}

/**
 * Centered lower-third stackable toast rail (max 3 pills).
 * Never overlaps the header, navigation bars, scoreboard, or commentary;
 * pointer-events-none on the wrapper guarantees zero interference with page interactions.
 */
export function CelebrationToast() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  return (
    <div className="fixed bottom-[calc(7.35rem+env(safe-area-inset-bottom))] lg:bottom-8 inset-x-0 z-50 flex flex-col items-center gap-2 pointer-events-none px-4">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <LowerThirdToast key={toast.id} toast={toast} onDismiss={dismissToast} />
        ))}
      </AnimatePresence>
    </div>
  );
}
