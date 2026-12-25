import { teams } from '../match.ts';
import type { Ball } from '../engine.ts';
import type { EventBus } from '../redis/bus.ts';
import type { AiGateway } from './gateway.ts';
import type { AiArtifactRepository, CommentaryRecord } from './repository.ts';

const ALL_PLAYERS = [...teams.IND, ...teams.AUS];

/**
 * Deterministic factual fallback shown ONLY when AI is unavailable or quota-capped.
 * Always explicitly tagged source: 'fallback' — never misrepresented as AI commentary.
 */
export function formatDeterministicCommentary(ball: Ball): string {
  const overBall = `${ball.over - 1}.${ball.isLegal ? ball.ball : ball.ball - 1}`;
  if (ball.isWicket) {
    const how = ball.wicket === 'runOut' ? `run out` : `${ball.wicket} by ${ball.bowler}`;
    return `${overBall} WICKET! ${ball.dismissed} is ${how}. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.extraType === 'wide') {
    return `${overBall} ${ball.bowler} bowls a wide to ${ball.batter}, +${ball.runs} extra${ball.runs > 1 ? 's' : ''}. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.extraType === 'noBall') {
    return `${overBall} No-ball from ${ball.bowler} to ${ball.batter}, +${ball.runs} run${ball.runs === 1 ? '' : 's'}. Free hit coming up!`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legBye') {
    const label = ball.extraType === 'legBye' ? 'leg bye' : 'bye';
    return `${overBall} ${ball.runs} ${label}${ball.runs === 1 ? '' : 's'} off ${ball.bowler} to ${ball.batter}. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.batterRuns === 6) {
    return `${overBall} SIX! ${ball.batter} sends ${ball.bowler} over the rope. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.batterRuns === 4) {
    return `${overBall} FOUR! ${ball.batter} finds the boundary off ${ball.bowler}. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.runs === 0) {
    return `${overBall} Dot ball. ${ball.bowler} keeps ${ball.batter} quiet. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  return `${overBall} ${ball.batter} takes ${ball.runs} run${ball.runs === 1 ? '' : 's'} off ${ball.bowler}. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
}

const INVENTED_DETAIL_RE =
  /\b(?:maiden|maidens|consecutive|hat[- ]?trick|century|half[- ]?century|fifty|yorker|full\s+toss|bouncer|short\s+ball|slower\s+ball|googly|doosra|length\s+ball|cover\s+drive|straight\s+drive|pull\s+shot|hook\s+shot|sweep|reverse\s+sweep|scoop|upper\s+cut|cut\s+shot|flick|lofted|slip|gully|long[- ]?on|long[- ]?off|mid[- ]?wicket|mid[- ]?on|mid[- ]?off|square\s+leg|fine\s+leg|third\s+man|deep\s+cover)\b/;

/**
 * Strips any LLM-written score suffix so the server always appends the authoritative score.
 */
export function attachAuthoritativeScore(aiText: string, ball: Ball): string {
  const cleaned = aiText
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/[,\s—-]+(?:IND|AUS)\s+\d+\s*\/\s*\d+\.?\s*$/i, '')
    .replace(/[.!\s]+$/, '');
  return `${cleaned}. ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
}

/**
 * Validates that generated commentary only references players involved in this delivery
 * and does not falsely claim a wicket, wrong run count, or invented delivery/field details.
 */
export function checkCommentaryFacts(text: string, ball: Ball): { ok: boolean; reason?: string } {
  const cleaned = text.trim();
  if (cleaned.length < 8) return { ok: false, reason: `too_short(${cleaned.length})` };
  if (cleaned.length > 220) return { ok: false, reason: `too_long(${cleaned.length})` };

  const allowed = new Set(
    [ball.batter, ball.nonStriker, ball.bowler, ball.dismissed].filter(Boolean) as string[],
  );
  for (const player of ALL_PLAYERS) {
    if (allowed.has(player)) continue;
    const re = new RegExp(`\\b${player}\\b`, 'i');
    if (re.test(cleaned)) return { ok: false, reason: `wrong_player(${player})` };
  }

  const lower = cleaned.toLowerCase();
  // Ensure the commentary actually names both key actors from this delivery.
  if (!lower.includes(ball.batter.toLowerCase())) return { ok: false, reason: 'missing_batter' };
  if (!lower.includes(ball.bowler.toLowerCase())) return { ok: false, reason: 'missing_bowler' };

  // Strip the score (e.g. "158/3") and over notation (e.g. "18.6") before checking claims.
  const withoutScoreAndOver = lower
    .replace(/\b\d+\s*\/\s*\d+\b/g, ' ')
    .replace(/\b\d+\.\d+\b/g, ' ');

  // Reject invented pitch/shot/fielding/streak claims not present in ball data.
  const inventedMatch = withoutScoreAndOver.match(INVENTED_DETAIL_RE);
  if (inventedMatch) return { ok: false, reason: `invented(${inventedMatch[0]})` };

  if (
    !ball.isWicket &&
    /\b(?:wicket|wickets|caught|bowled\s+him|bowled\s+out|lbw|stumped|run\s+out|hit\s+wicket|dismissed|departs|gone!|strikes!|strikes\b)/.test(
      withoutScoreAndOver,
    )
  ) {
    return { ok: false, reason: 'false_wicket' };
  }

  const isSix = ball.batterRuns === 6;
  const isFour = ball.batterRuns === 4 || (ball.extraType !== null && ball.extras >= 4);
  const sixRe = /\b(?:six|sixer|sixers|sixed|sixes|maximum|maximums|over\s+the\s+rope|6\s+runs?)\b/;
  const fourRe = /\b(?:four|fours|boundary|boundaries|4\s+runs?)\b/;

  if (!isSix && sixRe.test(withoutScoreAndOver)) return { ok: false, reason: 'false_six' };
  if (!isFour && fourRe.test(withoutScoreAndOver)) return { ok: false, reason: 'false_four' };

  if (ball.extraType !== 'wide' && /\b(?:wide|wides)\b/.test(withoutScoreAndOver)) {
    return { ok: false, reason: 'false_wide' };
  }
  if (ball.extraType !== 'noBall' && /\b(?:no[- ]?ball|free\s+hit)\b/.test(withoutScoreAndOver)) {
    return { ok: false, reason: 'false_noball' };
  }
  if (
    ball.extraType !== 'bye' &&
    ball.extraType !== 'legBye' &&
    /\b(?:bye|byes|leg[- ]?bye|leg[- ]?byes)\b/.test(withoutScoreAndOver)
  ) {
    return { ok: false, reason: 'false_bye' };
  }

  if (ball.runs === 0 && /\b(?:single|double|triple|scores?\s+[1-6]|for\s+[1-6]|[1-6]\s+runs?)\b/.test(withoutScoreAndOver)) {
    return { ok: false, reason: 'false_runs_on_dot' };
  }

  // Exact run-count checks for clean legal scoring shots (1, 2, 3, 4, 6).
  if (ball.extraType === null && !ball.isWicket) {
    if (ball.runs === 1 && /\b(?:dot|no\s+run|two|double|three|triple|2\s+runs?|3\s+runs?)\b/.test(withoutScoreAndOver)) {
      return { ok: false, reason: 'wrong_runs_on_1' };
    }
    if (ball.runs === 2 && /\b(?:dot|no\s+run|single|one\s+run|three|triple|1\s+runs?|3\s+runs?)\b/.test(withoutScoreAndOver)) {
      return { ok: false, reason: 'wrong_runs_on_2' };
    }
    if (ball.runs === 3 && /\b(?:dot|no\s+run|single|one\s+run|two|double|1\s+runs?|2\s+runs?)\b/.test(withoutScoreAndOver)) {
      return { ok: false, reason: 'wrong_runs_on_3' };
    }
    if (isFour && /\b(?:dot|no\s+run|single|double|triple|1\s+runs?|2\s+runs?|3\s+runs?)\b/.test(withoutScoreAndOver)) {
      return { ok: false, reason: 'wrong_runs_on_4' };
    }
    if (isSix && /\b(?:dot|no\s+run|single|double|triple|1\s+runs?|2\s+runs?|3\s+runs?)\b/.test(withoutScoreAndOver)) {
      return { ok: false, reason: 'wrong_runs_on_6' };
    }
  }

  return { ok: true };
}

export function validateCommentaryFacts(text: string, ball: Ball): boolean {
  return checkCommentaryFacts(text, ball).ok;
}

function formatEventLabel(ball: Ball): string {
  if (ball.isWicket) {
    const how = ball.wicket === 'runOut' ? 'run out' : String(ball.wicket);
    return `WICKET (${ball.dismissed} out, ${how})`;
  }
  if (ball.extraType === 'wide') return `WIDE (+${ball.runs} extra${ball.runs === 1 ? '' : 's'}, no wicket)`;
  if (ball.extraType === 'noBall') return `NO-BALL (+${ball.runs} run${ball.runs === 1 ? '' : 's'}, free hit next, no wicket)`;
  if (ball.extraType === 'bye') return `${ball.runs} BYE${ball.runs === 1 ? '' : 'S'} (not off bat, no wicket)`;
  if (ball.extraType === 'legBye') return `${ball.runs} LEG BYE${ball.runs === 1 ? '' : 'S'} (not off bat, no wicket)`;
  if (ball.batterRuns === 6) return 'SIX (6 runs off the bat, no wicket)';
  if (ball.batterRuns === 4) return 'FOUR (4 runs off the bat, no wicket)';
  if (ball.runs === 0) return 'DOT BALL (0 runs, no wicket)';
  return `${ball.runs} run${ball.runs === 1 ? '' : 's'} (no wicket)`;
}

function compactBallFact(ball: Ball): string {
  const ov = `${ball.over - 1}.${ball.isLegal ? ball.ball : Math.max(0, ball.ball - 1)}`;
  return `seq=${ball.seq} | ${ov} | ${ball.bowler} to ${ball.batter} | ${formatEventLabel(ball)}`;
}

export type CommentaryIdleMode = 'skip' | 'batch';

export class CommentaryService {
  private readonly gateway: AiGateway;
  private readonly repo: AiArtifactRepository;
  private readonly bus: EventBus;
  private readonly matchId: string;
  private readonly batchSize: number;
  private readonly idleMode: CommentaryIdleMode;
  private idleBuffer: Ball[] = [];

  constructor(options: {
    gateway: AiGateway;
    repo: AiArtifactRepository;
    bus: EventBus;
    matchId?: string;
    batchSize?: number;
    idleMode?: CommentaryIdleMode;
  }) {
    this.gateway = options.gateway;
    this.repo = options.repo;
    this.bus = options.bus;
    this.matchId = options.matchId ?? 'demo';
    this.batchSize = options.batchSize ?? 6;
    this.idleMode = options.idleMode ?? 'batch';
  }

  /**
   * Generates commentary once per delivery.
   * - When viewers are active: low-latency single-ball AI generation.
   * - When idle (0 viewers):
   *   - 'skip' (zero-budget default in worker): persists an honest deterministic fallback (0 AI tokens).
   *   - 'batch': micro-batches deliveries to amortize prompt overhead.
   */
  async handleBall(ball: Ball, activeViewers: number): Promise<CommentaryRecord[]> {
    if (activeViewers > 0) {
      const rec = await this.generateSingle(ball);
      return [rec];
    }

    if (this.idleMode === 'skip') {
      const rec = await this.persistAndPublish(
        ball,
        formatDeterministicCommentary(ball),
        'fallback',
        'deterministic',
        'template-v1',
        null,
      );
      return [rec];
    }

    this.idleBuffer.push(ball);
    if (this.idleBuffer.length >= this.batchSize) {
      return this.flushIdleBatch();
    }
    return [];
  }

  async flushIdleBatch(): Promise<CommentaryRecord[]> {
    if (this.idleBuffer.length === 0) return [];
    const batch = this.idleBuffer.splice(0, this.batchSize);
    if (batch.length === 1 || !this.gateway.hasProviders) {
      const out: CommentaryRecord[] = [];
      for (const ball of batch) out.push(await this.generateSingle(ball));
      return out;
    }

    try {
      const res = await this.gateway.generate({
        task: 'commentary_batch',
        system:
          'Write one crisp factual T20 line per delivery (max 12 words each, NO score). Include BOTH bowler and batter names and exact event only. Avoid shot names, ball lengths, field positions, maidens, or invented extras. Reply ONLY with a JSON object mapping each numeric seq key (e.g. {"4693": "..."}) to its line.',
        prompt: batch.map(compactBallFact).join('\n'),
        maxTokens: batch.length * 24,
        temperature: 0.1,
        timeoutMs: 12_000,
        jsonMode: true,
      });
      const jsonText = (() => {
        const s = res.text.indexOf('{');
        const e = res.text.lastIndexOf('}');
        return s !== -1 && e > s ? res.text.slice(s, e + 1) : res.text;
      })();
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const entries = Object.entries(parsed);
      const results: CommentaryRecord[] = [];
      for (const ball of batch) {
        const keyStr = String(ball.seq);
        const rawVal =
          parsed[keyStr] ??
          parsed[`seq=${keyStr}`] ??
          parsed[`seq_${keyStr}`] ??
          entries.find(([k]) => k.replace(/\D+/g, '') === keyStr)?.[1];
        const line = typeof rawVal === 'string' ? rawVal.trim() : '';
        const check = checkCommentaryFacts(line, ball);
        if (!check.ok) {
          console.warn(
            `[commentary] batch rejected seq=${ball.seq} reason=${check.reason} text=${JSON.stringify(line.slice(0, 70))}`,
          );
        }
        const rec = await this.persistAndPublish(
          ball,
          check.ok ? attachAuthoritativeScore(line, ball) : formatDeterministicCommentary(ball),
          check.ok ? 'ai' : 'fallback',
          check.ok ? res.provider : 'deterministic',
          check.ok ? res.model : 'template-v1',
          Math.round(res.latencyMs / batch.length),
        );
        results.push(rec);
      }
      return results;
    } catch (err) {
      console.warn(
        `[commentary] batch AI error (size=${batch.length}):`,
        err instanceof Error ? err.message : String(err),
      );
      const out: CommentaryRecord[] = [];
      for (const ball of batch) {
        out.push(
          await this.persistAndPublish(
            ball,
            formatDeterministicCommentary(ball),
            'fallback',
            'deterministic',
            'template-v1',
            null,
          ),
        );
      }
      return out;
    }
  }

  async generateSingle(ball: Ball): Promise<CommentaryRecord> {
    if (!this.gateway.hasProviders) {
      return this.persistAndPublish(
        ball,
        formatDeterministicCommentary(ball),
        'fallback',
        'deterministic',
        'template-v1',
        null,
      );
    }

    try {
      const res = await this.gateway.generate({
        task: 'commentary',
        system:
          'Write ONE short factual T20 line (max 12 words, NO score). Include BOTH bowler and batter names and the exact event only. NEVER invent shot types, ball lengths, field positions, maidens, sixes, fours, or wickets.',
        prompt: compactBallFact(ball),
        maxTokens: 28,
        temperature: 0.1,
      });
      const check = checkCommentaryFacts(res.text, ball);
      if (!check.ok) {
        console.warn(
          `[commentary] single rejected seq=${ball.seq} reason=${check.reason} text=${JSON.stringify(res.text.slice(0, 70))}`,
        );
      }
      return this.persistAndPublish(
        ball,
        check.ok ? attachAuthoritativeScore(res.text, ball) : formatDeterministicCommentary(ball),
        check.ok ? 'ai' : 'fallback',
        check.ok ? res.provider : 'deterministic',
        check.ok ? res.model : 'template-v1',
        res.latencyMs,
      );
    } catch (err) {
      console.warn(
        `[commentary] single AI error seq=${ball.seq}:`,
        err instanceof Error ? err.message : String(err),
      );
      return this.persistAndPublish(
        ball,
        formatDeterministicCommentary(ball),
        'fallback',
        'deterministic',
        'template-v1',
        null,
      );
    }
  }

  private async persistAndPublish(
    ball: Ball,
    text: string,
    source: 'ai' | 'fallback',
    provider: string,
    model: string,
    latencyMs: number | null,
  ): Promise<CommentaryRecord> {
    const rec = await this.repo.saveCommentary({
      seq: ball.seq,
      matchId: this.matchId,
      gameId: ball.gameId,
      text,
      provider,
      model,
      source,
      latencyMs,
    });
    void this.bus
      .publish({
        matchId: this.matchId,
        eventType: 'commentary',
        seq: rec.seq,
        payload: JSON.stringify({
          type: 'commentary',
          matchId: this.matchId,
          seq: rec.seq,
          gameId: rec.gameId,
          text: rec.text,
          source: rec.source,
          provider: rec.provider,
        }),
      })
      .catch(() => {});
    return rec;
  }
}
