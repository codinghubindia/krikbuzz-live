import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { SpeakAnswerButton } from '../components/BonusFeatures';

export function ChatScreen() {
  const token = useAppStore((s) => s.token);
  const user = useAppStore((s) => s.user);
  const messages = useAppStore((s) => s.chatMessages);
  const setChatHistory = useAppStore((s) => s.setChatHistory);
  const appendChatMessage = useAppStore((s) => s.appendChatMessage);
  const setTab = useAppStore((s) => s.setTab);

  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void api
      .getChat()
      .then((res) => setChatHistory(res.messages))
      .catch(() => {});
  }, [setChatHistory]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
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
      setError(err instanceof ApiError ? err.message : 'Could not send message. Please try again.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Pavilion Lounge</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Live Fan Chat
          </h1>
        </div>
        <span className="eyebrow">Moderated · 5 msgs / 10s</span>
      </div>

      <div className="surface-card flex flex-col h-[calc(100vh-15rem)] min-h-[420px]">
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.length === 0 ? (
            <div className="py-16 text-center text-sm text-[var(--text-muted)]">
              No messages yet. Start the match conversation.
            </div>
          ) : (
            messages.map((m) => {
              const mine = user?.id === m.userId;
              return (
                <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                  <div className="mb-1 flex items-center gap-2 text-xs uppercase tracking-[0.1em] text-[var(--text-muted)]">
                    <span className="font-bold text-[var(--text-secondary)]">{m.userName}</span>
                    <span className="tabular-nums">
                      {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div
                    className={`max-w-[82%] rounded-sm px-4 py-2.5 text-base leading-relaxed break-words border ${
                      mine
                        ? 'bg-[var(--accent-gold)] text-[var(--on-gold)] border-[var(--accent-gold)] font-medium'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border)]'
                    }`}
                  >
                    {m.text}
                  </div>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {error && (
          <div className="mx-4 mb-2 border-l-2 border-[var(--accent-wicket)] bg-[var(--accent-wicket-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-wicket)]">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void onSubmit(e)} className="border-t border-[var(--border)] p-3 sm:p-4 flex gap-2.5">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={400}
            placeholder={token ? 'Write a message about the match...' : 'Sign in to join live chat...'}
            className="flex-1 rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-3 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending}
            className="rounded-sm bg-[var(--accent-gold)] px-6 py-3 text-sm font-bold uppercase tracking-[0.12em] text-[var(--on-gold)] hover:opacity-90 disabled:opacity-50"
          >
            Send
          </button>
        </form>
      </div>
    </div>
  );
}

const SUGGESTIONS = [
  'Who is the highest scorer?',
  'Who has taken the most wickets?',
  'What is the current partnership?',
  'What happened in the previous over?',
  'Which over was the most expensive?',
  'How many runs are required to win?',
];

export interface AskTurn {
  question: string;
  answer: string;
  seq: number;
  gameId: number;
  intent: string;
  verified: boolean;
}

export function AskMatchScreen({ extraInputSlot }: { extraInputSlot?: (setQ: (s: string) => void) => React.ReactNode }) {
  const token = useAppStore((s) => s.token);
  const setTab = useAppStore((s) => s.setTab);
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setError(err instanceof ApiError ? err.message : 'Failed to answer question.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Match Statistician</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Ask the Match
          </h1>
        </div>
        <span className="eyebrow !text-[var(--accent-live)]">Grounded · Verified Stats</span>
      </div>

      <div className="surface-card flex flex-col h-[calc(100vh-15rem)] min-h-[420px]">
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {turns.length === 0 && (
            <div className="space-y-5 py-8 max-w-2xl mx-auto text-center">
              <p className="font-editorial italic text-xl text-[var(--text-secondary)]">
                Ask factual questions directly from the persisted match log.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => void ask(s)}
                    className="rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)] transition"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {turns.map((t, i) => (
            <div key={i} className="space-y-3">
              <div className="flex justify-end">
                <div className="max-w-[80%] rounded-sm border border-[var(--accent-gold)] bg-[var(--accent-gold-soft)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)]">
                  {t.question}
                </div>
              </div>
              <div className="border-l-2 border-[var(--accent-gold)] pl-4 space-y-1.5 max-w-[90%]">
                <p className="font-editorial text-xl leading-snug text-[var(--text-primary)]">{t.answer}</p>
                <div className="flex flex-wrap items-center justify-between gap-3 eyebrow tabular-nums">
                  <div className="flex items-center gap-3">
                    <span className={t.verified ? 'text-[var(--accent-live)]' : 'text-[var(--accent-gold)]'}>
                      {t.verified ? 'Verified Stat' : t.intent}
                    </span>
                    <span>Game #{t.gameId} · Seq #{t.seq}</span>
                  </div>
                  <SpeakAnswerButton text={t.answer} />
                </div>
              </div>
            </div>
          ))}
          {loading && <div className="eyebrow animate-pulse">Checking match records...</div>}
          {error && <div className="text-xs font-medium text-[var(--accent-wicket)]">{error}</div>}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(question);
          }}
          className="border-t border-[var(--border)] p-3 sm:p-4 flex items-center gap-2.5"
        >
          {extraInputSlot?.(setQuestion)}
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={300}
            placeholder={token ? 'e.g. Compare Rohit and Kohli...' : 'Sign in to ask a question...'}
            className="flex-1 rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-3 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="rounded-sm bg-[var(--accent-gold)] px-6 py-3 text-sm font-bold uppercase tracking-[0.12em] text-[var(--on-gold)] hover:opacity-90 disabled:opacity-50"
          >
            Ask
          </button>
        </form>
      </div>
    </div>
  );
}
