/**
 * Zero-asset synthesized cricket atmosphere using the Web Audio API.
 * Strictly opt-in (default muted). Zero MP3 downloads.
 */

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  return ctx;
}

/** Crisp wooden bat-on-ball knock. */
export function playBatKnock(gain = 0.08) {
  const c = getCtx();
  if (!c) return;
  const now = c.currentTime;
  const osc = c.createOscillator();
  const amp = c.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(260, now);
  osc.frequency.exponentialRampToValueAtTime(90, now + 0.075);
  amp.gain.setValueAtTime(gain, now);
  amp.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
  osc.connect(amp).connect(c.destination);
  osc.start(now);
  osc.stop(now + 0.09);
}

/** Warm rising stadium chord shimmer on FOUR / SIX. */
export function playBoundarySwell(isSix: boolean) {
  const c = getCtx();
  if (!c) return;
  playBatKnock(0.11);
  const now = c.currentTime;
  const freqs = isSix ? [392, 493.88, 587.33, 783.99] : [329.63, 415.3, 493.88];
  freqs.forEach((f, idx) => {
    const osc = c.createOscillator();
    const amp = c.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, now + idx * 0.045);
    amp.gain.setValueAtTime(0.001, now + idx * 0.045);
    amp.gain.linearRampToValueAtTime(isSix ? 0.055 : 0.045, now + idx * 0.045 + 0.06);
    amp.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + (isSix ? 0.55 : 0.36));
    osc.connect(amp).connect(c.destination);
    osc.start(now + idx * 0.045);
    osc.stop(now + idx * 0.045 + 0.6);
  });
}

/** Quick wooden stump rattle bursts on WICKET. */
export function playWicketRattle() {
  const c = getCtx();
  if (!c) return;
  const now = c.currentTime;
  [0, 0.05, 0.11].forEach((offset, i) => {
    const osc = c.createOscillator();
    const amp = c.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(210 - i * 35, now + offset);
    osc.frequency.exponentialRampToValueAtTime(68, now + offset + 0.065);
    amp.gain.setValueAtTime(0.07 - i * 0.015, now + offset);
    amp.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.075);
    osc.connect(amp).connect(c.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.08);
  });
}

export function playDeliverySound(ball: { isWicket: boolean; batterRuns: number; runs: number }) {
  try {
    if (ball.isWicket) playWicketRattle();
    else if (ball.batterRuns === 6) playBoundarySwell(true);
    else if (ball.batterRuns === 4) playBoundarySwell(false);
    else if (ball.runs > 0) playBatKnock(0.055);
  } catch {
    // Ignore audio errors when browser autoplay policies block playback.
  }
}
