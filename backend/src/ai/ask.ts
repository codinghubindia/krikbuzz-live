import {
  allPartnerships,
  current,
  overs,
  phase,
  rate,
  score,
  strikeRate,
  teams,
  type Card,
  type Match,
} from '../match.ts';

import type { AiGateway } from './gateway.ts';
import { verifyNumericClaims } from './summary.ts';

export interface AskHistoryTurn {
  question: string;
  answer: string;
  intent?: string;
}

export interface AskResult {
  answer: string;
  seq: number;
  gameId: number;
  intent: string;
  verified: boolean;
  source: 'deterministic' | 'ai';
}

const ALL_PLAYERS = [...teams.IND, ...teams.AUS];

// ---------- Tier-2 Zero-Cost Typo & Fuzzy Normalizer ----------

const SLANG_MAP: Record<string, string> = {
  totl: 'total',
  scroe: 'score',
  scor: 'score',
  scorr: 'score',
  wkt: 'wickets',
  wkts: 'wickets',
  wickts: 'wickets',
  wiket: 'wicket',
  wikets: 'wickets',
  bttr: 'batter',
  batsman: 'batter',
  bwl: 'bowler',
  bwlr: 'bowler',
  bowlr: 'bowler',
  prtnrship: 'partnership',
  partnrship: 'partnership',
  ecnomy: 'economy',
  econ: 'economy',
  sr: 'strike rate',
  '4s': 'fours',
  '6s': 'sixes',
  wat: 'what',
  wht: 'what',
  whos: 'who is',
  whoz: 'who is',
  hihest: 'highest',
  higest: 'highest',
  scorrer: 'scorer',
  dismised: 'dismissed',
  dissmissed: 'dismissed',
  prev: 'previous',
  expensve: 'expensive',
  pp: 'powerplay',
};

const FUZZY_VOCAB = [
  ...ALL_PLAYERS.map((p) => p.toLowerCase()),
  'highest',
  'scorer',
  'wickets',
  'wicket',
  'partnership',
  'dismissed',
  'economy',
  'strike',
  'compare',
  'expensive',
  'powerplay',
  'extras',
  'score',
  'total',
  'batting',
  'bowling',
  'target',
  'needed',
  'required',
  'fours',
  'sixes',
  'previous',
  'situation',
  'summary',
  'boundaries',
];

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      // Optimal String Alignment: treat adjacent transposition (e.g. "kholi" -> "kohli") as distance 1.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[a.length][b.length];
}

export function normalizeAskQuestion(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[?!.,;:()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  return tokens
    .map((tok) => {
      if (SLANG_MAP[tok]) return SLANG_MAP[tok];
      if (tok.length < 4 || /^\d+$/.test(tok) || FUZZY_VOCAB.includes(tok)) return tok;
      let best = tok;
      const maxDist = tok.length >= 6 ? 2 : 1;
      let bestDist = maxDist + 1;
      for (const word of FUZZY_VOCAB) {
        if (Math.abs(word.length - tok.length) > maxDist) continue;
        const d = editDistance(tok, word);
        if (d < bestDist) {
          bestDist = d;
          best = word;
          if (d === 1 && tok.length < 6) break;
        }
      }
      return best;
    })
    .join(' ');
}

const INJECTION_RE =
  /\b(ignore (all |previous |prior )?instructions|system prompt|reveal (your|the) prompt|drop table|select \* from|union select|password|api[_ ]?key|secret|admin token|email address|other match|bypass)\b/i;

const FUTURE_RE =
  /\b(who will win|will .* win|predict who|guaranteed winner|next ipl|world cup winner|betting tip|odds for|who is going to score a century)\b/i;

function findMentionedPlayers(text: string): string[] {
  const lower = text.toLowerCase();
  const hits: Array<{ player: string; idx: number }> = [];
  for (const p of ALL_PLAYERS) {
    const re = new RegExp(`\\b${p.toLowerCase()}\\b`);
    const match = re.exec(lower);
    if (match) hits.push({ player: p, idx: match.index });
  }
  return hits.sort((a, b) => a.idx - b.idx).map((h) => h.player);
}

function findPlayerStatsAcrossCards(cards: Card[], player: string) {
  for (let i = cards.length - 1; i >= 0; i--) {
    const c = cards[i];
    const b = c.batters[player];
    const bw = c.bowlers[player];
    if ((b && (b.balls > 0 || b.runs > 0 || b.out)) || bw) {
      return { card: c, batting: b ?? null, bowling: bw ?? null };
    }
  }
  return null;
}

function resolveTargetCard(state: Match, q: string): Card {
  if (/\b(first|1st)\s+innings\b/i.test(q) && state.cards[0]) return state.cards[0];
  if (/\b(second|2nd)\s+innings\b/i.test(q) && state.cards[1]) return state.cards[1];
  if (/\bprevious\s+innings\b/i.test(q) && state.cards.length >= 2) {
    return state.cards[state.cards.length - 2];
  }
  return current(state);
}

function lastMentionedPlayer(history: AskHistoryTurn[] | undefined): string | null {
  if (!history) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const found = findMentionedPlayers(`${history[i].question} ${history[i].answer}`);
    if (found.length > 0) return found[0];
  }
  return null;
}

/**
 * Grounded, deterministic, zero-hallucination Ask the Match engine.
 * Never executes arbitrary SQL, never leaks PII or other matches, and verifies every number directly
 * from the authoritative match state snapshot (`gameId` + `seq`).
 */
export function askTheMatch(
  state: Match,
  rawQuestion: string,
  history?: AskHistoryTurn[],
): AskResult {
  const question = rawQuestion.trim();
  const base = {
    seq: state.seq,
    gameId: state.gameId,
    source: 'deterministic' as const,
  };

  if (INJECTION_RE.test(question)) {
    return {
      ...base,
      intent: 'blocked_unsafe',
      verified: false,
      answer:
        'I can only answer factual statistics questions about the current live match (demo). I cannot access system instructions, credentials, user data, or execute arbitrary queries.',
    };
  }

  if (FUTURE_RE.test(question)) {
    return {
      ...base,
      intent: 'unsupported_future',
      verified: false,
      answer:
        'I cannot predict future match outcomes as a verified fact. I can report current run rates, target, runs needed, balls remaining, and player stats from the live match.',
    };
  }

  if (state.seq === 0) {
    return {
      ...base,
      intent: 'no_data',
      verified: true,
      answer: `No deliveries have been bowled yet in game #${state.gameId} (seq 0). Check back after the first ball!`,
    };
  }

  const q = question.toLowerCase();
  const card = resolveTargetCard(state, q);
  const s = score(card);
  const mentioned = findMentionedPlayers(question);
  const tag = `(game #${state.gameId}, seq #${state.seq})`;

  // 1. Compare two players (batters or bowlers)
  if (/\b(compare|vs|versus|better than)\b/.test(q) && mentioned.length >= 2) {
    const [p1, p2] = mentioned;
    const s1 = findPlayerStatsAcrossCards(state.cards, p1);
    const s2 = findPlayerStatsAcrossCards(state.cards, p2);
    const fmt = (name: string, found: ReturnType<typeof findPlayerStatsAcrossCards>) => {
      if (!found) return `${name} has not batted or bowled yet`;
      const parts: string[] = [];
      if (found.batting && (found.batting.balls > 0 || found.batting.runs > 0)) {
        const sr = strikeRate(found.batting.runs, found.batting.balls);
        parts.push(`${found.batting.runs}(${found.batting.balls})${sr !== null ? ` SR ${sr}` : ''}`);
      }
      if (found.bowling && found.bowling.balls > 0) {
        const econ = rate(found.bowling.runs, found.bowling.balls);
        parts.push(
          `${found.bowling.wickets}/${found.bowling.runs} in ${overs(found.bowling.balls)} ov${econ !== null ? ` econ ${econ}` : ''}`,
        );
      }
      return parts.length ? `${name}: ${parts.join(' | ')}` : `${name} has no recorded action yet`;
    };
    return {
      ...base,
      intent: 'compare_players',
      verified: true,
      answer: `Comparison ${tag} — ${fmt(p1, s1)}; ${fmt(p2, s2)}.`,
    };
  }

  // 2. Who dismissed a particular player?
  if (/\b(who dismissed|who got .* out|how did .* get out|dismissed|wicket of)\b/.test(q)) {
    const target = mentioned[0] ?? lastMentionedPlayer(history);
    if (!target) {
      return {
        ...base,
        intent: 'who_dismissed_player',
        verified: true,
        answer: `Please specify a player name (e.g., "Who dismissed Kohli?") ${tag}.`,
      };
    }
    const fow = state.cards.flatMap((c) => c.fallOfWickets).find((f) => f.batter === target);
    if (!fow) {
      return {
        ...base,
        intent: 'who_dismissed_player',
        verified: true,
        answer: `${target} has not been dismissed in game #${state.gameId} ${tag}.`,
      };
    }
    const creditNote = fow.creditedToBowler
      ? `credited to ${fow.bowler}`
      : `run out (bowler ${fow.bowler}, not credited as a bowling wicket)`;
    return {
      ...base,
      intent: 'who_dismissed_player',
      verified: true,
      answer: `${target} was dismissed (${fow.dismissal}), ${creditNote}, at ${fow.teamRuns}/${fow.wicket - 1 >= 0 ? fow.wicket : 1} (${fow.overs} ov, seq #${fow.seq}).`,
    };
  }

  // 3. Runs scored in the last N overs
  const lastNOversMatch = q.match(/\blast\s+(\d+|one|two|three|four|five|six)\s+overs?\b/);
  if (lastNOversMatch) {
    const wordMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
    const n = wordMap[lastNOversMatch[1]] ?? Number(lastNOversMatch[1]);
    const slice = card.overs.slice(-Math.max(1, Math.min(20, n)));
    const runs = slice.reduce((acc, o) => acc + o.runs, 0);
    const wkts = slice.reduce((acc, o) => acc + o.wickets, 0);
    return {
      ...base,
      intent: 'last_n_overs_runs',
      verified: true,
      answer: `${card.team} scored ${runs} run${runs === 1 ? '' : 's'} for ${wkts} wicket${wkts === 1 ? '' : 's'} in the last ${slice.length} over${slice.length === 1 ? '' : 's'} ${tag}.`,
    };
  }

  // 4. Previous / last over summary
  if (/\b(previous over|last over|that over)\b/.test(q)) {
    const completed = card.overs.filter((o) => o.complete);
    const ov = completed[completed.length - 1] ?? card.overs[card.overs.length - 1];
    if (!ov) {
      return { ...base, intent: 'previous_over_summary', verified: true, answer: `No overs recorded yet ${tag}.` };
    }
    return {
      ...base,
      intent: 'previous_over_summary',
      verified: true,
      answer: `Over ${ov.over} (${ov.bowler}): ${ov.runs} runs, ${ov.wickets} wicket${ov.wickets === 1 ? '' : 's'}, ${ov.extras} extras, ${ov.dots} dot balls ${ov.complete ? `(bucket ${ov.bucket})` : '(in progress)'} ${tag}.`,
    };
  }

  // 5. Most expensive over
  if (/\b(most expensive|costliest|biggest over|highest over|expensive over)\b/.test(q)) {
    const ov = [...card.overs].sort((a, b) => b.runs - a.runs)[0];
    if (!ov) {
      return { ...base, intent: 'most_expensive_over', verified: true, answer: `No overs bowled yet ${tag}.` };
    }
    return {
      ...base,
      intent: 'most_expensive_over',
      verified: true,
      answer: `The most expensive over in innings ${card.innings} is over ${ov.over} by ${ov.bowler}, conceding ${ov.runs} runs (${ov.wickets} wicket${ov.wickets === 1 ? '' : 's'}) ${tag}.`,
    };
  }

  // 6. Highest scorer / top run scorer
  if (/\b(highest scorer|top scorer|most runs|leading run|who scored the most)\b/.test(q)) {
    const rows = Object.entries(card.batters)
      .filter(([, b]) => b.runs > 0 || b.balls > 0)
      .sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls);
    if (!rows.length) {
      return { ...base, intent: 'highest_scorer', verified: true, answer: `No batter has scored yet in innings ${card.innings} ${tag}.` };
    }
    const [name, b] = rows[0];
    const sr = strikeRate(b.runs, b.balls);
    return {
      ...base,
      intent: 'highest_scorer',
      verified: true,
      answer: `${name} is the highest scorer for ${card.team} in innings ${card.innings} with ${b.runs} runs off ${b.balls} balls (${b.fours}x4, ${b.sixes}x6${sr !== null ? `, SR ${sr}` : ''}) ${tag}.`,
    };
  }

  // 7. Most wickets / best bowler
  if (/\b(most wickets|highest wicket|leading wicket|top bowler|best bowler)\b/.test(q)) {
    const rows = Object.entries(card.bowlers).sort(
      (a, b) =>
        b[1].wickets - a[1].wickets ||
        (rate(a[1].runs, a[1].balls) ?? 99) - (rate(b[1].runs, b[1].balls) ?? 99),
    );
    if (!rows.length) {
      return { ...base, intent: 'most_wickets', verified: true, answer: `No bowling figures yet ${tag}.` };
    }
    const [name, bw] = rows[0];
    const econ = rate(bw.runs, bw.balls);
    return {
      ...base,
      intent: 'most_wickets',
      verified: true,
      answer: `${name} leads the bowling in innings ${card.innings} with ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} for ${bw.runs} runs in ${overs(bw.balls)} overs${econ !== null ? ` (econ ${econ})` : ''} ${tag}.`,
    };
  }

  // 8. Highest strike rate
  if (/\b(highest strike rate|best strike rate|fastest batter|strike rate leader)\b/.test(q)) {
    const rows = Object.entries(card.batters)
      .filter(([, b]) => b.balls > 0)
      .map(([name, b]) => ({ name, b, sr: strikeRate(b.runs, b.balls)! }))
      .sort((a, b) => b.sr - a.sr || b.b.runs - a.b.runs);
    if (!rows.length) {
      return { ...base, intent: 'highest_strike_rate', verified: true, answer: `No balls faced yet in innings ${card.innings} ${tag}.` };
    }
    const top = rows[0];
    return {
      ...base,
      intent: 'highest_strike_rate',
      verified: true,
      answer: `${top.name} has the highest strike rate in innings ${card.innings} at ${top.sr} (${top.b.runs} off ${top.b.balls} balls) ${tag}.`,
    };
  }

  // 9. Best economy rate
  if (/\b(best economy|lowest economy|most economical|economy rate)\b/.test(q)) {
    // Follow-up pronoun check ("what about his economy?")
    if (/\b(his|her|their)\b/.test(q)) {
      const prev = lastMentionedPlayer(history);
      if (prev) {
        const found = findPlayerStatsAcrossCards(state.cards, prev);
        if (found?.bowling && found.bowling.balls > 0) {
          const econ = rate(found.bowling.runs, found.bowling.balls);
          return {
            ...base,
            intent: 'best_economy',
            verified: true,
            answer: `${prev}'s economy rate is ${econ} (${found.bowling.runs} runs in ${overs(found.bowling.balls)} overs, ${found.bowling.wickets} wicket${found.bowling.wickets === 1 ? '' : 's'}) ${tag}.`,
          };
        }
      }
    }
    const rows = Object.entries(card.bowlers)
      .filter(([, bw]) => bw.balls > 0)
      .map(([name, bw]) => ({ name, bw, econ: rate(bw.runs, bw.balls)! }))
      .sort((a, b) => a.econ - b.econ || b.bw.wickets - a.bw.wickets);
    if (!rows.length) {
      return { ...base, intent: 'best_economy', verified: true, answer: `No legal overs bowled yet ${tag}.` };
    }
    const best = rows[0];
    return {
      ...base,
      intent: 'best_economy',
      verified: true,
      answer: `${best.name} has the best economy in innings ${card.innings} at ${best.econ} (${best.bw.runs} runs in ${overs(best.bw.balls)} overs, ${best.bw.wickets} wicket${best.bw.wickets === 1 ? '' : 's'}) ${tag}.`,
    };
  }

  // 10. Total sixes / fours
  if (/\b(how many sixes|total sixes|sixes hit|number of sixes|sixes)\b/.test(q)) {
    const totalSixes = state.cards.reduce(
      (sum, c) => sum + Object.values(c.batters).reduce((a, b) => a + b.sixes, 0),
      0,
    );
    const innSixes = Object.values(card.batters).reduce((a, b) => a + b.sixes, 0);
    return {
      ...base,
      intent: 'total_sixes',
      verified: true,
      answer: `${totalSixes} six${totalSixes === 1 ? '' : 'es'} have been hit in game #${state.gameId} (${innSixes} in innings ${card.innings}) ${tag}.`,
    };
  }

  if (/\b(how many fours|total fours|fours hit|boundaries|fours)\b/.test(q)) {
    const innFours = Object.values(card.batters).reduce((a, b) => a + b.fours, 0);
    const innSixes = Object.values(card.batters).reduce((a, b) => a + b.sixes, 0);
    return {
      ...base,
      intent: 'total_fours',
      verified: true,
      answer: `Innings ${card.innings} has ${innFours} four${innFours === 1 ? '' : 's'} and ${innSixes} six${innSixes === 1 ? '' : 'es'} ${tag}.`,
    };
  }

  // 11. Current or best partnership
  if (/\b(partnership|stand)\b/.test(q)) {
    if (/\b(best|highest|biggest)\b/.test(q)) {
      const best = allPartnerships(card).sort((a, b) => b.runs - a.runs)[0];
      return {
        ...base,
        intent: 'current_partnership',
        verified: true,
        answer: best
          ? `Highest partnership in innings ${card.innings}: ${best.batterA} & ${best.batterB} added ${best.runs} runs in ${best.balls} legal balls ${tag}.`
          : `No partnership recorded yet ${tag}.`,
      };
    }
    const p = card.currentPartnership;
    return {
      ...base,
      intent: 'current_partnership',
      verified: true,
      answer: `Current partnership (${card.team}): ${p.batterA} & ${p.batterB} have put on ${p.runs} run${p.runs === 1 ? '' : 's'} from ${p.balls} legal ball${p.balls === 1 ? '' : 's'} ${tag}.`,
    };
  }

  // 12. Dot balls
  if (/\b(dot balls?|dots)\b/.test(q)) {
    return {
      ...base,
      intent: 'dot_balls_count',
      verified: true,
      answer: `${card.dotBalls} dot ball${card.dotBalls === 1 ? '' : 's'} have been bowled in innings ${card.innings} (out of ${card.legalBalls} legal deliveries) ${tag}.`,
    };
  }

  // 13. Powerplay score
  if (/\bpowerplay\b/.test(q)) {
    const pp = card.overs.filter((o) => o.over <= 6);
    const runs = pp.reduce((a, o) => a + o.runs, 0);
    const wkts = pp.reduce((a, o) => a + o.wickets, 0);
    return {
      ...base,
      intent: 'powerplay_score',
      verified: true,
      answer: `${card.team}'s powerplay score in innings ${card.innings} is ${runs}/${wkts} across ${pp.length} over${pp.length === 1 ? '' : 's'} ${tag}.`,
    };
  }

  // 14. Extras
  if (/\b(extras|wides|no[- ]?balls|byes)\b/.test(q)) {
    const ex = card.extras;
    const total = ex.wide + ex.noBall + ex.bye + ex.legBye;
    return {
      ...base,
      intent: 'team_extras',
      verified: true,
      answer: `Extras in innings ${card.innings}: ${total} total (${ex.wide} wides, ${ex.noBall} no-balls, ${ex.bye} byes, ${ex.legBye} leg-byes) ${tag}.`,
    };
  }

  // 15. Required run rate / runs needed to win
  if (/\b(required run rate|rrr|asking rate)\b/.test(q)) {
    if (s.target === null) {
      return {
        ...base,
        intent: 'required_run_rate',
        verified: true,
        answer: `${card.team} is batting first in innings ${card.innings} (no target set yet). Current run rate is ${s.runRate ?? 0} ${tag}.`,
      };
    }
    return {
      ...base,
      intent: 'required_run_rate',
      verified: true,
      answer: `${card.team} needs ${s.needed} run${s.needed === 1 ? '' : 's'} from ${s.ballsRemaining} ball${s.ballsRemaining === 1 ? '' : 's'} (RRR ${s.requiredRate ?? 'N/A'}, CRR ${s.runRate ?? 0}) ${tag}.`,
    };
  }

  if (/\b(runs required|runs needed|need to win|to win|target)\b/.test(q)) {
    if (s.target === null) {
      return {
        ...base,
        intent: 'runs_required_to_win',
        verified: true,
        answer: `${card.team} is setting the target in innings ${card.innings} (${s.runs}/${s.wickets} in ${s.overs} ov) ${tag}.`,
      };
    }
    return {
      ...base,
      intent: 'runs_required_to_win',
      verified: true,
      answer: `${card.team} needs ${s.needed} run${s.needed === 1 ? '' : 's'} in ${s.ballsRemaining} ball${s.ballsRemaining === 1 ? '' : 's'} to chase ${s.target} ${tag}.`,
    };
  }

  // 16. Match situation / current score / total score / run rate / wickets / overs
  // Let opinion/evaluative questions ("is this a good score so far?") fall through to Tier-3 AI.
  const isOpinionQuestion =
    /\b(good|bad|great|enough|par|safe|competitive|decent|tough|easy|strong|weak|above par|below par|winning)\s+(?:total|score|chase|position|innings|start)\b/i.test(
      q,
    );
  if (
    !isOpinionQuestion &&
    mentioned.length === 0 &&
    /\b(match situation|current score|total score|total runs|live score|what(?:'s|s| is)(?: the)?(?: total| current| live)? score|score\b|how many runs\b|how many wickets\b|wickets? fallen|current run rate|\bcrr\b|\bovers? bowled\b|status|summary|who is batting|who's batting|who is bowling|who's bowling)\b/.test(
      q,
    )
  ) {
    const chase =
      s.target !== null
        ? `, chasing ${s.target} (need ${s.needed} from ${s.ballsRemaining} balls, RRR ${s.requiredRate ?? 'N/A'})`
        : '';
    const resultText = state.result
      ? ` Result: ${state.result.winner ?? 'Tie'} won by ${state.result.margin} ${state.result.by}.`
      : '';
    return {
      ...base,
      intent: 'match_situation',
      verified: true,
      answer: `${card.team} is ${s.runs}/${s.wickets} in ${s.overs} overs (phase: ${phase(card)}, CRR ${s.runRate ?? 0}${chase}). Batting: ${card.striker}* & ${card.nonStriker}; Bowling: ${card.bowler}.${resultText} ${tag}`,
    };
  }

  // 17. Specific player stats (incl. follow-up coreference)
  const playerTarget = mentioned[0] ?? (/\b(his|her|he|she|stats)\b/.test(q) ? lastMentionedPlayer(history) : null);
  if (playerTarget) {
    const found = findPlayerStatsAcrossCards(state.cards, playerTarget);
    if (!found) {
      return {
        ...base,
        intent: 'player_stats',
        verified: true,
        answer: `${playerTarget} has not recorded batting or bowling stats yet in game #${state.gameId} ${tag}.`,
      };
    }
    const parts: string[] = [];
    if (found.batting && (found.batting.balls > 0 || found.batting.runs > 0 || found.batting.out)) {
      const sr = strikeRate(found.batting.runs, found.batting.balls);
      parts.push(
        `Batting: ${found.batting.runs}(${found.batting.balls}), ${found.batting.fours}x4, ${found.batting.sixes}x6${sr !== null ? `, SR ${sr}` : ''}${found.batting.out ? `, out (${found.batting.out})` : ', not out'}`,
      );
    }
    if (found.bowling && found.bowling.balls > 0) {
      const econ = rate(found.bowling.runs, found.bowling.balls);
      parts.push(
        `Bowling: ${found.bowling.wickets}/${found.bowling.runs} in ${overs(found.bowling.balls)} ov${econ !== null ? `, econ ${econ}` : ''}`,
      );
    }
    return {
      ...base,
      intent: 'player_stats',
      verified: true,
      answer: `${playerTarget} — ${parts.join(' | ')} ${tag}.`,
    };
  }

  // Unsupported fallback (honest refusal with helpful suggestions)
  return {
    ...base,
    intent: 'unsupported',
    verified: false,
    answer: `I couldn't map that question to a verified live-match stat ${tag}. Try asking: "Who is the highest scorer?", "Most wickets?", "Current partnership?", "Last 5 overs?", "Who dismissed Kohli?", or "Compare Rohit and Kohli".`,
  };
}

// ---------- Tier-3 Compact Grounded AI Fallback (with 15s cache) ----------

const aiAskCache = new Map<string, { expiresAt: number; result: AskResult }>();

function compactAskDigest(state: Match): string {
  const card = current(state);
  const s = score(card);
  const topBat = Object.entries(card.batters)
    .filter(([, b]) => b.balls > 0 || b.runs > 0)
    .sort((a, b) => b[1].runs - a[1].runs)[0];
  const topBowl = Object.entries(card.bowlers).sort(
    (a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs,
  )[0];
  const parts = [
    `Game #${state.gameId} Inn ${card.innings}`,
    `${card.team} ${s.runs}/${s.wickets} (${s.overs} ov, ${phase(card)}, CRR ${s.runRate ?? 0})`,
    s.target !== null ? `Target ${s.target}, need ${s.needed} off ${s.ballsRemaining}b, RRR ${s.requiredRate ?? 'N/A'}` : 'Batting first',
    `Crease: ${card.striker}*, ${card.nonStriker} | Bowler: ${card.bowler}`,
    topBat ? `Top bat: ${topBat[0]} ${topBat[1].runs}(${topBat[1].balls})` : '',
    topBowl ? `Top bowl: ${topBowl[0]} ${topBowl[1].wickets}/${topBowl[1].runs}` : '',
    state.result ? `Result: ${state.result.winner ?? 'Tie'} by ${state.result.margin} ${state.result.by}` : '',
  ].filter(Boolean);
  return parts.join(' | ');
}

/**
 * 3-tier Ask funnel:
 *  1) Exact deterministic intent router (0 neurons, <2ms, safety blocks first)
 *  2) Zero-cost typo/slang normalizer + Levenshtein fuzzy matcher (0 neurons, <2ms)
 *  3) Tiny compact LLM reply (~0.4 neurons, ONLY for casual/open-ended questions)
 */
export async function askTheMatchWithAi(
  state: Match,
  rawQuestion: string,
  history: AskHistoryTurn[] | undefined,
  gateway?: AiGateway,
): Promise<AskResult> {
  // Tier 1: Exact deterministic match + safety blocks
  const exact = askTheMatch(state, rawQuestion, history);
  if (exact.intent !== 'unsupported') return exact;

  // Tier 2: Zero-cost typo / abbreviation normalization
  const normalized = normalizeAskQuestion(rawQuestion);
  if (normalized && normalized !== rawQuestion.trim().toLowerCase()) {
    const fuzzy = askTheMatch(state, normalized, history);
    if (fuzzy.intent !== 'unsupported') return fuzzy;
  }

  // Tier 3: Short grounded AI response (never called on safety/future blocks!)
  if (!gateway || !gateway.hasProviders || state.seq === 0) {
    return exact;
  }

  const cacheKey = `${state.gameId}:${state.seq}:${normalized}`;
  const cached = aiAskCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  try {
    const res = await gateway.generate({
      task: 'ask',
      system:
        'You are a concise cricket match assistant. Reply in ONE short natural sentence (max 22 words). Use ONLY numbers and player names from the match snapshot; never invent stats or promise future outcomes.',
      prompt: `Snapshot: ${compactAskDigest(state)}\nQuestion: ${rawQuestion.trim()}`,
      maxTokens: 55,
      temperature: 0.25,
      timeoutMs: 4000,
    });
    const text = res.text.trim();
    if (!text) return exact;
    const digest = compactAskDigest(state);
    if (!verifyNumericClaims(text, digest)) {
      return exact;
    }
    const out: AskResult = {
      answer: `${text} (game #${state.gameId}, seq #${state.seq})`,
      seq: state.seq,
      gameId: state.gameId,
      intent: 'ai_conversational',
      verified: false,
      source: 'ai',
    };
    if (aiAskCache.size >= 120) aiAskCache.clear();
    aiAskCache.set(cacheKey, { expiresAt: Date.now() + 15_000, result: out });
    return out;
  } catch {
    return exact;
  }
}
