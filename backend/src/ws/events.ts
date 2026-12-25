import type { Ball } from '../engine.ts';
import type { BusMessage } from '../redis/bus.ts';

export type LifecycleEventType =
  | 'ball'
  | 'commentary'
  | 'scoreboard'
  | 'predictionLocked'
  | 'predictionResult'
  | 'leaderboard'
  | 'chat'
  | 'wicket'
  | 'inningsComplete'
  | 'matchComplete'
  | 'matchStarted';

/**
 * Builds additive lifecycle events emitted right after a committed ball event.
 * Keeps the official `{ type: 'ball', seq }` event strictly unchanged.
 */
export function buildLifecycleMessages(
  matchId: string,
  ball: Ball & { timestamp: number },
  previousGameId: number | null,
): BusMessage[] {
  const messages: BusMessage[] = [];

  if (previousGameId !== null && ball.gameId !== previousGameId) {
    messages.push({
      matchId,
      eventType: 'matchStarted',
      seq: ball.seq,
      payload: JSON.stringify({
        type: 'matchStarted',
        matchId,
        seq: ball.seq,
        gameId: ball.gameId,
        teams: ['IND', 'AUS'],
        battingFirst: ball.team,
        timestamp: ball.timestamp,
      }),
    });
  }

  if (ball.deliveryInOver === 1) {
    messages.push({
      matchId,
      eventType: 'predictionLocked',
      seq: ball.seq,
      payload: JSON.stringify({
        type: 'predictionLocked',
        matchId,
        seq: ball.seq,
        gameId: ball.gameId,
        innings: ball.innings,
        over: ball.over,
        timestamp: ball.timestamp,
      }),
    });
  }

  if (ball.isWicket) {
    messages.push({
      matchId,
      eventType: 'wicket',
      seq: ball.seq,
      payload: JSON.stringify({
        type: 'wicket',
        matchId,
        seq: ball.seq,
        gameId: ball.gameId,
        innings: ball.innings,
        over: ball.over,
        dismissed: ball.dismissed,
        wicket: ball.wicket,
        bowler: ball.bowler,
        creditedToBowler: ball.creditedToBowler,
        score: ball.score,
        timestamp: ball.timestamp,
      }),
    });
  }

  if (ball.overComplete || (ball.inningsComplete && ball.score.legalBalls % 6 !== 0)) {
    messages.push({
      matchId,
      eventType: 'predictionResult',
      seq: ball.seq,
      payload: JSON.stringify({
        type: 'predictionResult',
        matchId,
        seq: ball.seq,
        gameId: ball.gameId,
        innings: ball.innings,
        over: ball.over,
        actualRuns: ball.overRuns,
        bucket: ball.overComplete ? ball.bucket : null,
        voided: !ball.overComplete,
        timestamp: ball.timestamp,
      }),
    });
  }

  if (ball.inningsComplete) {
    messages.push({
      matchId,
      eventType: 'inningsComplete',
      seq: ball.seq,
      payload: JSON.stringify({
        type: 'inningsComplete',
        matchId,
        seq: ball.seq,
        gameId: ball.gameId,
        innings: ball.innings,
        team: ball.team,
        score: ball.score,
        timestamp: ball.timestamp,
      }),
    });
  }

  if (ball.result) {
    messages.push({
      matchId,
      eventType: 'matchComplete',
      seq: ball.seq,
      payload: JSON.stringify({
        type: 'matchComplete',
        matchId,
        seq: ball.seq,
        gameId: ball.gameId,
        result: ball.result,
        score: ball.score,
        timestamp: ball.timestamp,
      }),
    });
  }

  return messages;
}
