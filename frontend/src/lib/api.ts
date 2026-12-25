import type {
  AdminMetrics,
  AuthUser,
  BallEvent,
  Bucket,
  ChatMessage,
  CommentaryItem,
  InningsSummary,
  LeaderboardEntry,
  MatchSnapshot,
} from '../types';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  opts: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export const api = {
  getMatch: () => request<MatchSnapshot>('/api/matches/demo'),
  getBallsSince: (since: number) => request<{ balls: BallEvent[] }>(`/api/matches/demo/balls?since=${since}`),
  getCommentary: (since = 0) =>
    request<{ commentary: CommentaryItem[] }>(`/api/matches/demo/commentary?since=${since}`),
  getSummaries: (gameId?: number) =>
    request<{ summaries: InningsSummary[] }>(
      `/api/matches/demo/summaries${gameId ? `?gameId=${gameId}` : ''}`,
    ),
  getLeaderboard: (token?: string | null) =>
    request<{ leaderboard: LeaderboardEntry[]; me: LeaderboardEntry | null }>(
      '/api/matches/demo/leaderboard',
      {},
      token,
    ),
  getChat: (before?: string) =>
    request<{ messages: ChatMessage[]; nextCursor: string | null }>(
      `/api/matches/demo/chat?limit=60${before ? `&before=${encodeURIComponent(before)}` : ''}`,
    ),
  sendChat: (token: string, text: string, clientMsgId: string) =>
    request<{ message: ChatMessage }>(
      '/api/matches/demo/chat',
      { method: 'POST', body: JSON.stringify({ text, clientMsgId }) },
      token,
    ),
  signup: (email: string, password: string, name: string) =>
    request<{ token: string; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),
  login: (email: string, password: string) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  me: (token: string) => request<{ user: AuthUser }>('/api/auth/me', {}, token),
  submitPrediction: (token: string, payload: { innings: number; over: number; bucket: Bucket }) =>
    request<{ prediction: { id: string; gameId: number; innings: number; over: number; bucket: Bucket; status: string } }>(
      '/api/matches/demo/predictions',
      { method: 'POST', body: JSON.stringify(payload) },
      token,
    ),
  getMyPredictions: (token: string) =>
    request<{
      window: MatchSnapshot['predictionWindow'];
      standing: LeaderboardEntry | null;
      predictions: Array<{
        id: string;
        gameId: number;
        innings: number;
        over: number;
        bucket: Bucket;
        status: string;
        submittedAt: string;
        result: { actualBucket: Bucket | null; actualRuns: number; points: number; outcome: string } | null;
      }>;
    }>('/api/matches/demo/predictions/me', {}, token),
  askMatch: (
    token: string,
    question: string,
    history: Array<{ question: string; answer: string; intent?: string }>,
  ) =>
    request<{ answer: string; seq: number; gameId: number; intent: string; verified: boolean }>(
      '/api/matches/demo/ask',
      { method: 'POST', body: JSON.stringify({ question, history }) },
      token,
    ),
  getAdminMetrics: (token: string) => request<AdminMetrics>('/api/admin/metrics', {}, token),
  adminSimulateBall: (token: string) =>
    request<{ ball: BallEvent }>('/api/matches/demo/simulate', { method: 'POST' }, token),
  reportClientLatency: (latencyMs: number) =>
    fetch('/api/matches/demo/client-latency', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latencyMs }),
    }).catch(() => {}),
};
