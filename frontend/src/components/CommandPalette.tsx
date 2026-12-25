import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { TabId } from '../types';

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  action: () => void;
}

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}) {
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIdx(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setIdx((v) => Math.min(filtered.length - 1, v + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setIdx((v) => Math.max(0, v - 1));
      } else if (e.key === 'Enter' && filtered[idx]) {
        e.preventDefault();
        filtered[idx].action();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, idx, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/55"
          />
          <div className="fixed inset-x-0 top-[14vh] z-50 flex justify-center px-4 pointer-events-none">
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Quick command palette"
              initial={{ opacity: 0, y: -10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className="pointer-events-auto w-full max-w-lg rounded-xl border border-white/40 bg-[#0d1f19]/96 shadow-2xl overflow-hidden"
            >
              <div className="flex items-center border-b border-white/20 px-4 py-3 gap-2">
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setIdx(0);
                  }}
                  placeholder="Jump to a screen or action…"
                  className="flex-1 bg-transparent text-base text-white placeholder:text-white/65 focus:outline-none"
                />
                <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-white/60 border border-white/25 rounded px-1.5 py-0.5">
                  Esc
                </span>
              </div>
              <div className="max-h-72 overflow-y-auto no-scrollbar p-2">
                {filtered.length === 0 ? (
                  <p className="p-4 text-center text-sm text-white/70">No matching commands.</p>
                ) : (
                  filtered.map((item, i) => (
                    <button
                      key={item.id}
                      onMouseEnter={() => setIdx(i)}
                      onClick={() => {
                        item.action();
                        onClose();
                      }}
                      className={`w-full flex items-center justify-between rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition ${
                        i === idx
                          ? 'bg-[var(--accent-gold)] text-[#0b1912] font-bold'
                          : 'text-white hover:bg-white/10'
                      }`}
                    >
                      <span style={i === idx ? { textShadow: 'none' } : undefined}>{item.label}</span>
                      <span
                        style={i === idx ? { textShadow: 'none' } : undefined}
                        className={`text-[10px] font-bold uppercase tracking-[0.12em] ${
                          i === idx ? 'text-[#0b1912]/70' : 'text-white/55'
                        }`}
                      >
                        {item.group}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
}

export function buildDefaultCommands(opts: {
  isAdmin: boolean;
  setTab: (t: TabId) => void;
  openRail: () => void;
  toggleSound: () => void;
  soundEnabled: boolean;
  exportPoster: () => void;
}): CommandItem[] {
  const nav: Array<[TabId, string]> = [
    ['live', 'Go to Live Scoreboard'],
    ['feed', 'Go to Ball-by-Ball Commentary'],
    ['scorecard', 'Go to Full Scorecard'],
    ['predict', 'Go to Over Predictions'],
    ['leaderboard', 'Go to Live Rankings'],
    ['chat', 'Go to Fan Chat'],
    ['ask', 'Go to Ask the Match'],
    ['home', 'Go to Matches'],
    ['profile', 'Go to Profile'],
    ...(opts.isAdmin ? [['admin', 'Go to Operations Dashboard'] as [TabId, string]] : []),
  ];

  return [
    ...nav.map(([id, label]) => ({
      id: `nav-${id}`,
      label,
      group: 'Navigate',
      action: () => opts.setTab(id),
    })),
    {
      id: 'act-rail',
      label: 'Open Live Chat · Ask Rail',
      group: 'Action',
      action: () => {
        opts.setTab('live');
        opts.openRail();
      },
    },
    {
      id: 'act-sound',
      label: opts.soundEnabled ? 'Mute Match Audio SFX' : 'Enable Match Audio SFX',
      group: 'Action',
      action: opts.toggleSound,
    },
    {
      id: 'act-poster',
      label: 'Download Shareable Match Poster (PNG)',
      group: 'Share',
      action: opts.exportPoster,
    },
  ];
}
