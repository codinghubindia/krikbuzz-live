import { z } from 'zod';
import {
  allPartnerships,
  overs,
  rate,
  strikeRate,
  type Card,
} from '../match.ts';
import type { AiGateway } from './gateway.ts';
import type { AiArtifactRepository, InningsSummaryRecord } from './repository.ts';

const summaryOutputSchema = z.object({
  summary: z.string().trim().min(20).max(400),
  highlights: z.tuple([
    z.string().trim().min(10).max(180),
    z.string().trim().min(10).max(180),
    z.string().trim().min(10).max(180),
  ]),
});

export interface InningsDigest {
  gameId: number;
  innings: number;
  team: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number | null;
  topBatter: { name: string; runs: number; balls: number; sr: number | null } | null;
  bestBowler: { name: string; wickets: number; runs: number; overs: string; econ: number | null } | null;
  bestPartnership: { batters: string; runs: number; balls: number } | null;
  mostExpensiveOver: { over: number; bowler: string; runs: number } | null;
  powerplayRuns: number;
  powerplayWickets: number;
  deathRuns: number;
  deathWickets: number;
}

export function computeInningsDigest(gameId: number, c: Card): InningsDigest {
  const batters = Object.entries(c.batters)
    .filter(([, s]) => s.balls > 0 || s.runs > 0)
    .sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls);
  const topBatter = batters[0]
    ? {
        name: batters[0][0],
        runs: batters[0][1].runs,
        balls: batters[0][1].balls,
        sr: strikeRate(batters[0][1].runs, batters[0][1].balls),
      }
    : null;

  const bowlers = Object.entries(c.bowlers).sort(
    (a, b) =>
      b[1].wickets - a[1].wickets ||
      (rate(a[1].runs, a[1].balls) ?? 99) - (rate(b[1].runs, b[1].balls) ?? 99),
  );
  const bestBowler = bowlers[0]
    ? {
        name: bowlers[0][0],
        wickets: bowlers[0][1].wickets,
        runs: bowlers[0][1].runs,
        overs: overs(bowlers[0][1].balls),
        econ: rate(bowlers[0][1].runs, bowlers[0][1].balls),
      }
    : null;

  const partnerships = allPartnerships(c).sort((a, b) => b.runs - a.runs);
  const bestPartnership = partnerships[0]
    ? {
        batters: `${partnerships[0].batterA} & ${partnerships[0].batterB}`,
        runs: partnerships[0].runs,
        balls: partnerships[0].balls,
      }
    : null;

  const expensive = [...c.overs].sort((a, b) => b.runs - a.runs)[0];
  const mostExpensiveOver = expensive
    ? { over: expensive.over, bowler: expensive.bowler, runs: expensive.runs }
    : null;

  const pp = c.overs.filter((o) => o.over <= 6);
  const death = c.overs.filter((o) => o.over >= 16);

  return {
    gameId,
    innings: c.innings,
    team: c.team,
    runs: c.runs,
    wickets: c.wickets,
    overs: overs(c.legalBalls),
    runRate: rate(c.runs, c.legalBalls),
    topBatter,
    bestBowler,
    bestPartnership,
    mostExpensiveOver,
    powerplayRuns: pp.reduce((s, o) => s + o.runs, 0),
    powerplayWickets: pp.reduce((s, o) => s + o.wickets, 0),
    deathRuns: death.reduce((s, o) => s + o.runs, 0),
    deathWickets: death.reduce((s, o) => s + o.wickets, 0),
  };
}

/**
 * Extracts all numeric values from a text string and verifies every number exists
 * inside the authoritative JSON fact object. Prevents fabricated LLM numbers.
 */
function extractJsonObject(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start !== -1 && end > start) return stripped.slice(start, end + 1);
  return stripped;
}

export function verifyNumericClaims(text: string, factsJson: unknown): boolean {
  const allowed = new Set<string>();
  const factNums = JSON.stringify(factsJson).match(/\d+(?:\.\d+)?/g) ?? [];
  for (const n of factNums) {
    const num = Number(n);
    allowed.add(n);
    allowed.add(String(num));
    allowed.add(String(Math.round(num)));
    if (Number.isFinite(num)) allowed.add(num.toFixed(1));
  }
  // Common structural cricket numbers safe in summaries (innings 1/2, 3 highlights).
  const claimed = text.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const c of claimed) {
    if (!allowed.has(c) && !allowed.has(String(Number(c)))) return false;
  }
  return true;
}

export function buildFallbackInningsSummary(digest: InningsDigest): {
  summaryText: string;
  highlights: [string, string, string];
} {
  const rrText = digest.runRate === null ? '' : ` at ${digest.runRate} RPO`;
  const summaryText = `${digest.team} finished innings ${digest.innings} on ${digest.runs}/${digest.wickets} in ${digest.overs} overs${rrText}.`;

  const h1 = digest.topBatter
    ? `Top scorer: ${digest.topBatter.name} with ${digest.topBatter.runs} runs off ${digest.topBatter.balls} balls.`
    : `Team total reached ${digest.runs}/${digest.wickets}.`;
  const h2 = digest.bestBowler
    ? `Best bowler: ${digest.bestBowler.name} took ${digest.bestBowler.wickets}/${digest.bestBowler.runs} in ${digest.bestBowler.overs} overs.`
    : `Powerplay produced ${digest.powerplayRuns}/${digest.powerplayWickets}.`;
  const h3 = digest.mostExpensiveOver
    ? `Most expensive over: over ${digest.mostExpensiveOver.over} by ${digest.mostExpensiveOver.bowler} went for ${digest.mostExpensiveOver.runs} runs.`
    : `Powerplay produced ${digest.powerplayRuns}/${digest.powerplayWickets}.`;

  return { summaryText, highlights: [h1, h2, h3] };
}

export class InningsSummaryService {
  private readonly gateway: AiGateway;
  private readonly repo: AiArtifactRepository;

  constructor(gateway: AiGateway, repo: AiArtifactRepository) {
    this.gateway = gateway;
    this.repo = repo;
  }

  async generateAndSave(gameId: number, card: Card): Promise<InningsSummaryRecord> {
    const digest = computeInningsDigest(gameId, card);
    if (!this.gateway.hasProviders) {
      const fb = buildFallbackInningsSummary(digest);
      return this.repo.saveSummary({
        gameId,
        innings: card.innings,
        summaryText: fb.summaryText,
        highlights: fb.highlights,
        provider: 'deterministic',
        model: 'template-v1',
        source: 'fallback',
      });
    }

    try {
      const res = await this.gateway.generate({
        task: 'summary',
        system:
          'Summarize this cricket innings strictly from the JSON digest. Return ONLY valid JSON (no markdown): {"summary": string, "highlights": [string, string, string]} with EXACTLY 3 concise highlights. Copy numbers verbatim from the JSON; never invent any numbers or players.',
        prompt: JSON.stringify(digest),
        maxTokens: 320,
        temperature: 0.15,
        timeoutMs: 12_000,
        jsonMode: true,
      });
      const parsed = summaryOutputSchema.parse(JSON.parse(extractJsonObject(res.text)));
      const allText = [parsed.summary, ...parsed.highlights].join(' ');
      if (!verifyNumericClaims(allText, digest)) {
        throw Error(`Numeric verification failed on AI innings summary: ${allText.slice(0, 140)}`);
      }
      return this.repo.saveSummary({
        gameId,
        innings: card.innings,
        summaryText: parsed.summary,
        highlights: parsed.highlights,
        provider: res.provider,
        model: res.model,
        source: 'ai',
      });
    } catch (err) {
      console.warn(
        `[summary] AI error game=${gameId} innings=${card.innings}:`,
        err instanceof Error ? err.message : String(err),
      );
      const fb = buildFallbackInningsSummary(digest);
      return this.repo.saveSummary({
        gameId,
        innings: card.innings,
        summaryText: fb.summaryText,
        highlights: fb.highlights,
        provider: 'deterministic',
        model: 'template-v1',
        source: 'fallback',
      });
    }
  }
}
