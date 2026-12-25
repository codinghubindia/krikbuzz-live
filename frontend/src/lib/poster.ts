import type { MatchSnapshot } from '../types';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Generates a crisp 1080×608 shareable match poster PNG client-side using HTML5 Canvas.
 * Zero backend cost, zero external dependencies.
 */
export async function downloadMatchPoster(snapshot: MatchSnapshot): Promise<boolean> {
  const W = 1080;
  const H = 608;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  // Background stadium image (falls back gracefully to rich gradient if unavailable)
  const bg = await loadImage('/assets/stadium-anime.jpg');
  if (bg) {
    const scale = Math.max(W / bg.width, H / bg.height);
    const dw = bg.width * scale;
    const dh = bg.height * scale;
    ctx.drawImage(bg, (W - dw) / 2, (H - dh) / 2, dw, dh);
  } else {
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#0f2f40');
    grad.addColorStop(1, '#123822');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  // Balanced editorial scrim for razor-sharp typography
  const scrim = ctx.createLinearGradient(0, 0, 0, H);
  scrim.addColorStop(0, 'rgba(8, 20, 28, 0.56)');
  scrim.addColorStop(0.55, 'rgba(8, 20, 24, 0.54)');
  scrim.addColorStop(1, 'rgba(8, 24, 16, 0.88)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

  // Top accent bar (blue -> gold -> emerald)
  const bar = ctx.createLinearGradient(0, 0, W, 0);
  bar.addColorStop(0, '#38bdf8');
  bar.addColorStop(0.52, '#ffd166');
  bar.addColorStop(1, '#4ade80');
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, W, 7);

  // Border frame
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 36, W - 72, H - 72);

  // Brand + Match header
  ctx.fillStyle = '#ffd166';
  ctx.font = '700 20px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('KRIKBUZZ LIVE', 72, 96);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`GAME #${snapshot.gameId}  ·  INNINGS ${snapshot.innings}`, W - 72, 96);
  ctx.textAlign = 'left';

  // Fixture title
  const fullTeam = snapshot.team === 'IND' ? 'India' : 'Australia';
  const oppTeam = snapshot.team === 'IND' ? 'Australia' : 'India';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 44px "Fraunces", Georgia, serif';
  ctx.fillText(`${fullTeam} vs ${oppTeam}`, 72, 182);

  // Giant score
  ctx.font = '900 156px "Big Shoulders Display", "Arial Narrow", sans-serif';
  ctx.fillStyle = '#ffffff';
  const scoreText = `${snapshot.score.runs}/${snapshot.score.wickets}`;
  ctx.fillText(scoreText, 72, 342);
  const sw = ctx.measureText(scoreText).width;
  ctx.fillStyle = '#4ade80';
  ctx.font = '700 44px "Big Shoulders Display", "Arial Narrow", sans-serif';
  ctx.fillText(`${snapshot.score.overs} OVERS`, 92 + sw, 342);

  // Result or chase status line
  const card = snapshot.cards[snapshot.cards.length - 1];
  const subline = snapshot.result
    ? snapshot.result.winner
      ? `${snapshot.result.winner} won by ${snapshot.result.margin} ${snapshot.result.by}`
      : 'Match Tied'
    : snapshot.score.target !== null
      ? `Target ${snapshot.score.target}  ·  Need ${snapshot.score.needed} off ${snapshot.score.ballsRemaining} balls  ·  RRR ${snapshot.score.requiredRate?.toFixed(2) ?? '—'}`
      : `Run Rate ${snapshot.score.runRate?.toFixed(2) ?? '—'}  ·  ${snapshot.score.wickets} down in ${snapshot.score.overs} overs`;
  ctx.fillStyle = '#ffd166';
  ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(subline, 72, 398);

  // Top batter & best bowler footer strip
  const topBat = Object.entries(card.batters).sort((a, b) => b[1].runs - a[1].runs)[0];
  const bestBowl = Object.entries(card.bowlers).sort(
    (a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs,
  )[0];

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.beginPath();
  ctx.moveTo(72, 444);
  ctx.lineTo(W - 72, 444);
  ctx.stroke();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('TOP BATTER', 72, 482);
  ctx.fillText('BEST BOWLER', 460, 482);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 28px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(topBat ? `${topBat[0]}  ${topBat[1].runs} (${topBat[1].balls})` : '—', 72, 522);
  ctx.fillText(
    bestBowl ? `${bestBowl[0]}  ${bestBowl[1].wickets}/${bestBowl[1].runs}` : '—',
    460,
    522,
  );

  // Download trigger
  const url = canvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.href = url;
  link.download = `krikbuzz-game-${snapshot.gameId}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}
