import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

// ---------- Voice Ask the Match (STT + Editable Transcript + TTS) ----------

interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecInstance) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecInstance;
    webkitSpeechRecognition?: new () => SpeechRecInstance;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function VoiceAskControls({ onTranscript }: { onTranscript: (text: string) => void }) {
  const [listening, setListening] = useState(false);
  const [supported] = useState(() => !!getSpeechRecognitionCtor());
  const recRef = useRef<SpeechRecInstance | null>(null);

  function toggleListen() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const spoken = event.results?.[0]?.[0]?.transcript ?? '';
      if (spoken.trim()) onTranscript(spoken.trim());
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  }

  if (!supported) {
    return (
      <span
        title="Voice input not supported in this browser — use text input"
        className="inline-flex h-10 w-10 items-center justify-center rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-muted)]"
      >
        <MicOff className="h-4 w-4" />
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={toggleListen}
      aria-label={listening ? 'Stop voice input' : 'Start voice input'}
      title={listening ? 'Listening... tap to stop' : 'Speak your question (editable before sending)'}
      className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-sm border transition ${
        listening
          ? 'border-[var(--accent-wicket)] bg-[var(--accent-wicket-soft)] text-[var(--accent-wicket)] animate-pulse'
          : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)]'
      }`}
    >
      <Mic className="h-4 w-4" />
    </button>
  );
}

export function SpeakAnswerButton({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  if (!supported) return null;

  function toggle() {
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-IN';
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utter);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={speaking ? 'Stop reading aloud' : 'Read answer aloud'}
      className="inline-flex items-center gap-1 rounded-sm border border-[var(--border)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-secondary)] hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)]"
    >
      {speaking ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
      {speaking ? 'Stop' : 'Listen'}
    </button>
  );
}

// ---------- Wicket Push Notifications Opt-In Card ----------

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export function PushSettingsCard() {
  const token = useAppStore((s) => s.token);
  const [status, setStatus] = useState<'loading' | 'unsupported' | 'unconfigured' | 'denied' | 'off' | 'on'>('loading');
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setStatus('unsupported');
      return;
    }
    if (Notification.permission === 'denied') {
      setStatus('denied');
      return;
    }
    void (async () => {
      try {
        const res = await fetch('/api/push/status', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json()) as { configured: boolean; subscribed: boolean };
        if (!data.configured) setStatus('unconfigured');
        else setStatus(data.subscribed ? 'on' : 'off');
      } catch {
        setStatus('unconfigured');
      }
    })();
  }, [token]);

  async function enable() {
    if (!token) return;
    setMsg(null);
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      setStatus('denied');
      setMsg('Permission denied. Re-enable notifications in browser site settings.');
      return;
    }
    try {
      const keyRes = await fetch('/api/push/vapid-public-key');
      const keyData = (await keyRes.json()) as { configured: boolean; publicKey: string | null };
      if (!keyData.configured || !keyData.publicKey) {
        setStatus('unconfigured');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
      });
      const json = sub.toJSON();
      const subRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          matchId: 'demo',
          endpoint: json.endpoint,
          keys: json.keys,
        }),
      });
      if (!subRes.ok) {
        const errBody = (await subRes.json().catch(() => null)) as { error?: string } | null;
        setMsg(errBody?.error ?? `Could not save push subscription (HTTP ${subRes.status}).`);
        return;
      }
      setStatus('on');
      setMsg('Wicket alerts enabled.');
    } catch {
      setMsg('Could not enable push alerts right now.');
    }
  }

  async function disable() {
    if (!token) return;
    setMsg(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setStatus('off');
      setMsg('Wicket alerts turned off.');
    } catch {
      setMsg('Could not remove push subscription.');
    }
  }

  return (
    <section className="surface-card p-6 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-editorial text-xl font-bold text-[var(--text-primary)]">Wicket Push Alerts</h2>
          <p className="text-sm text-[var(--text-muted)]">
            Background VAPID notifications whenever a wicket falls.
          </p>
        </div>

        {status === 'on' ? (
          <button
            onClick={() => void disable()}
            className="rounded-sm border border-[var(--accent-wicket)]/60 bg-[var(--accent-wicket-soft)] px-4 py-2 text-xs font-bold uppercase tracking-[0.12em] text-[var(--accent-wicket)]"
          >
            Disable Alerts
          </button>
        ) : status === 'off' ? (
          <button
            onClick={() => void enable()}
            className="rounded-sm bg-[var(--accent-gold)] px-4 py-2 text-xs font-bold uppercase tracking-[0.12em] text-[var(--on-gold)] hover:opacity-90"
          >
            Enable Alerts
          </button>
        ) : (
          <span className="eyebrow">
            {status === 'unsupported'
              ? 'Not supported'
              : status === 'denied'
                ? 'Blocked in browser'
                : status === 'unconfigured'
                  ? 'VAPID not configured'
                  : 'Checking...'}
          </span>
        )}
      </div>
      {msg && <p className="text-xs font-medium text-[var(--accent-gold)]">{msg}</p>}
    </section>
  );
}
