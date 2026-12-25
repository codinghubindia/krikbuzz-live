import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { api, ApiError } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { SpeakAnswerButton } from './BonusFeatures';
import type { AskTurn } from '../screens/ChatAndAsk';

const QUICK_ASKS = [
  'Who is the highest scorer?',
  'Who has taken the most wickets?',
  'What is the current partnership?',
  'How many runs are required to win?',
];

export type CompanionMode = 'chat' | 'ask';

function CompactChatPane() {
  const token = useAppStore((s) => s.token);
  const user = useAppStore((s) => s.user);
  const messages = useAppStore((s) => s.chatMessages);
  const setChatHistory = useAppStore((s) => s.setChatHistory);
  const appendChatMessage = useAppStore((s) => s.appendChatMessage);
  const setTab = useAppStore((s) => s.setTab);

  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (messages.length > 0) return;
    void api
      .getChat()
      .then((res) => setChatHistory(res.messages))
      .catch(() => {});
  }, [messages.length, setChatHistory]);

  useEffect(() => {
    // Scroll ONLY the internal sidebar container so the dashboard never jumps/scrolls!
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token) {
      setTab('auth');
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setError(null);
    try {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await api.sendChat(token, trimmed, id);
      appendChatMessage(res.message);
      setText('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send message.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <div
        ref={listRef}
        className="flex-1 overflow-y-auto no-scrollbar overscroll-contain px-4 py-3 space-y-3"
      >
        {messages.length === 0 ? (
          <p className="py-10 text-center text-sm text-white/80">
            No messages yet. Start the match chat!
          </p>
        ) : (
          messages.map((m) => {
            const mine = user?.id === m.userId;
            return (
              <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                <span className="mb-0.5 text-xs text-white/75">
                  <strong className="text-white/95">{m.userName}</strong> ·{' '}
                  {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
                <div
                  className={`max-w-[88%] rounded-md border px-3 py-2 text-sm leading-relaxed break-words ${
                    mine
                      ? 'border-[var(--accent-gold)] bg-[var(--accent-gold)] text-[#0b1912] font-medium'
                      : 'border-white/25 bg-black/25 text-white'
                  }`}
                >
                  {m.text}
                </div>
              </div>
            );
          })
        )}
      </div>

      {error && (
        <div className="mx-3 mb-2 border-l-2 border-[var(--accent-wicket)] bg-black/40 px-3 py-1.5 text-xs text-[#fca5a5]">
          {error}
        </div>
      )}

      <form onSubmit={(e) => void onSubmit(e)} className="border-t border-white/20 p-3 flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={400}
          placeholder={token ? 'Say something...' : 'Sign in to chat...'}
          className="min-w-0 flex-1 rounded-md border border-white/35 bg-black/20 px-3 py-2 text-sm text-white placeholder:text-white/70 focus:border-[var(--accent-gold)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending}
          style={{ textShadow: 'none' }}
          className="shrink-0 rounded-md bg-[var(--accent-gold)] px-4 py-2 text-xs font-bold uppercase tracking-[0.1em] text-[#0b1912] hover:opacity-90 disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </div>
  );
}

function CompactAskPane({
  extraInputSlot,
}: {
  extraInputSlot?: (setQ: (s: string) => void) => React.ReactNode;
}) {
  const token = useAppStore((s) => s.token);
  const setTab = useAppStore((s) => s.setTab);
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Scroll ONLY the internal Ask list container so the main dashboard never scrolls!
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, loading]);

  async function ask(raw: string) {
    if (!token) {
      setTab('auth');
      return;
    }
    const q = raw.trim();
    if (!q) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.askMatch(
        token,
        q,
        turns.slice(-4).map((t) => ({ question: t.question, answer: t.answer, intent: t.intent })),
      );
      setTurns((prev) => [...prev, { question: q, ...res }]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to answer.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <div
        ref={listRef}
        className="flex-1 overflow-y-auto no-scrollbar overscroll-contain px-4 py-3 space-y-4"
      >
        {turns.length === 0 && (
          <div className="space-y-2.5 py-2">
            <p className="font-editorial italic text-base text-white/90">
              Ask verified match stats without leaving the scoreboard.
            </p>
            <div className="flex flex-col gap-1.5">
              {QUICK_ASKS.map((s) => (
                <button
                  key={s}
                  onClick={() => void ask(s)}
                  className="rounded-md border border-white/25 bg-black/20 px-3 py-2 text-left text-sm text-white hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)] transition"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((t, i) => (
          <div key={i} className="space-y-2">
            <div className="flex justify-end">
              <div className="max-w-[88%] rounded-md border border-[var(--accent-gold)]/70 bg-black/30 px-3 py-1.5 text-sm text-white">
                {t.question}
              </div>
            </div>
            <div className="border-l-2 border-[var(--accent-gold)] pl-3 space-y-1">
              <p className="font-editorial text-base leading-snug text-white">{t.answer}</p>
              <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-[0.08em] text-white/80 tabular-nums">
                <span className={t.verified ? 'text-[var(--accent-turf)]' : 'text-[var(--accent-gold)]'}>
                  {t.verified ? 'Verified' : t.intent} · #{t.seq}
                </span>
                <SpeakAnswerButton text={t.answer} />
              </div>
            </div>
          </div>
        ))}
        {loading && <div className="eyebrow animate-pulse">Checking match log…</div>}
        {error && <div className="text-xs text-[#fca5a5]">{error}</div>}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="border-t border-white/20 p-3 flex items-center gap-2"
      >
        {extraInputSlot?.(setQuestion)}
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={300}
          placeholder={token ? 'Ask match stats...' : 'Sign in to ask...'}
          className="min-w-0 flex-1 rounded-md border border-white/35 bg-black/20 px-3 py-2 text-sm text-white placeholder:text-white/70 focus:border-[var(--accent-gold)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading}
          style={{ textShadow: 'none' }}
          className="shrink-0 rounded-md bg-[var(--accent-gold)] px-4 py-2 text-xs font-bold uppercase tracking-[0.1em] text-[#0b1912] hover:opacity-90 disabled:opacity-50"
        >
          Ask
        </button>
      </form>
    </div>
  );
}

export function LiveCompanionPanel({
  mode,
  onModeChange,
  onClose,
  extraInputSlot,
  className = '',
}: {
  mode: CompanionMode;
  onModeChange: (m: CompanionMode) => void;
  onClose: () => void;
  extraInputSlot?: (setQ: (s: string) => void) => React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-col min-h-0 ${className}`}>
      <div className="flex items-center justify-between border-b border-white/20 px-4 py-2.5">
        <div className="flex items-center gap-5">
          {(['chat', 'ask'] as const).map((m) => (
            <button
              key={m}
              onClick={() => onModeChange(m)}
              className={`relative py-1 text-sm font-bold uppercase tracking-[0.12em] transition ${
                mode === m ? 'text-[var(--accent-gold)]' : 'text-white/80 hover:text-white'
              }`}
            >
              {m === 'chat' ? 'Chat' : 'Ask'}
              {mode === m && (
                <motion.span
                  layoutId="companionTabRule"
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  className="absolute inset-x-0 -bottom-[11px] h-[2px] bg-[var(--accent-gold)]"
                />
              )}
            </button>
          ))}
        </div>
        <button
          onClick={onClose}
          className="text-xs font-bold uppercase tracking-[0.12em] text-white/80 hover:text-white"
          aria-label="Close Chat and Ask panel"
        >
          Hide
        </button>
      </div>

      {mode === 'chat' ? (
        <CompactChatPane />
      ) : (
        <CompactAskPane extraInputSlot={extraInputSlot} />
      )}
    </div>
  );
}

export function MobileCompanionSheet({
  open,
  mode,
  onModeChange,
  onClose,
  extraInputSlot,
}: {
  open: boolean;
  mode: CompanionMode;
  onModeChange: (m: CompanionMode) => void;
  onClose: () => void;
  extraInputSlot?: (setQ: (s: string) => void) => React.ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-40 bg-black/45 lg:hidden"
          />
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 40 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom))] inset-x-0 z-50 flex h-[62vh] flex-col rounded-t-2xl border-t border-white/35 bg-[#0c1d17]/95 shadow-2xl lg:hidden"
          >
            <LiveCompanionPanel
              mode={mode}
              onModeChange={onModeChange}
              onClose={onClose}
              extraInputSlot={extraInputSlot}
              className="flex-1"
            />
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
