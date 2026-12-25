export type AiTask = 'commentary' | 'commentary_batch' | 'ask' | 'summary' | 'moderation';

export interface AiRequest {
  task: AiTask;
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  jsonMode?: boolean;
}

export interface AiResponse {
  text: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedNeurons: number;
  latencyMs: number;
}

export interface AiUsageEvent {
  task: AiTask;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedNeurons: number;
  latencyMs: number;
  status: 'ok' | 'error' | 'circuit_open' | 'quota_skip';
  errorCode?: string;
}

export interface AiUsageSink {
  record(event: AiUsageEvent): void | Promise<void>;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  generate(req: AiRequest): Promise<AiResponse>;
}

/**
 * Verified 2026 Cloudflare Workers AI neuron conversion rates (approximate):
 * granite-4.0-h-micro: ~1,542 input / ~10,158 output neurons per 1M tokens.
 */
export function estimateCloudflareNeurons(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const isLlama1b = model.includes('llama-3.2-1b');
  const inRate = isLlama1b ? 2457 : 1542;
  const outRate = isLlama1b ? 18252 : 10158;
  return Number(((promptTokens * inRate + completionTokens * outRate) / 1_000_000).toFixed(4));
}

function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

// ---------- Circuit Breaker ----------

export type CircuitState = 'closed' | 'open' | 'half_open';

export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly nowFn: () => number;

  constructor(threshold = 3, cooldownMs = 30_000, nowFn: () => number = Date.now) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.nowFn = nowFn;
  }

  get currentState(): CircuitState {
    if (this.state === 'open' && this.nowFn() - this.openedAt >= this.cooldownMs) {
      this.state = 'half_open';
    }
    return this.state;
  }

  canExecute(): boolean {
    return this.currentState !== 'open';
  }

  recordSuccess() {
    this.failures = 0;
    this.state = 'closed';
  }

  recordFailure() {
    this.failures++;
    if (this.failures >= this.threshold || this.state === 'half_open') {
      this.state = 'open';
      this.openedAt = this.nowFn();
    }
  }
}

// ---------- Shared Daily Quota Store (Redis-backed across API & Worker) ----------

export interface QuotaStore {
  getUsed(dayUtc: string): Promise<number>;
  add(dayUtc: string, neurons: number): Promise<number>;
}

interface MinimalQuotaRedis {
  get(key: string): Promise<string | null>;
  incrbyfloat(key: string, increment: number): Promise<string>;
  expire(key: string, seconds: number): Promise<number>;
}

/**
 * Shared Redis-backed fractional neuron counter so api-1, api-2, and ai-worker
 * enforce a single exact daily UTC budget (e.g. 9,500 neurons) surviving restarts.
 */
export class RedisNeuronQuotaStore implements QuotaStore {
  private readonly redis: MinimalQuotaRedis;
  private readonly keyPrefix: string;

  constructor(redis: MinimalQuotaRedis, keyPrefix = 'ai:neurons') {
    this.redis = redis;
    this.keyPrefix = keyPrefix;
  }

  private key(dayUtc: string) {
    return `${this.keyPrefix}:${dayUtc}`;
  }

  async getUsed(dayUtc: string): Promise<number> {
    const raw = await this.redis.get(this.key(dayUtc));
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  async add(dayUtc: string, neurons: number): Promise<number> {
    if (!Number.isFinite(neurons) || neurons <= 0) return this.getUsed(dayUtc);
    const k = this.key(dayUtc);
    const nextRaw = await this.redis.incrbyfloat(k, Number(neurons.toFixed(4)));
    await this.redis.expire(k, 172_800); // 48h TTL keeps yesterday's key safe around UTC rollover
    const n = Number(nextRaw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
}

// ---------- Daily Quota Tracker ----------

export class DailyQuotaTracker {
  private dayKey = '';
  private requests = 0;
  private promptTokens = 0;
  private completionTokens = 0;
  private neurons = 0;
  private errors = 0;
  private totalLatencyMs = 0;
  private readonly dailyNeuronBudget: number;
  private readonly nowFn: () => number;

  constructor(dailyNeuronBudget = 9500, nowFn: () => number = Date.now) {
    this.dailyNeuronBudget = dailyNeuronBudget;
    this.nowFn = nowFn;
    this.rollIfNewDay();
  }

  get currentDayUtc(): string {
    this.rollIfNewDay();
    return this.dayKey;
  }

  get budget(): number {
    return this.dailyNeuronBudget;
  }

  syncUsed(usedNeurons: number) {
    this.rollIfNewDay();
    if (Number.isFinite(usedNeurons) && usedNeurons >= 0) {
      this.neurons = usedNeurons;
    }
  }

  private rollIfNewDay() {
    const key = new Date(this.nowFn()).toISOString().slice(0, 10);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.requests = 0;
      this.promptTokens = 0;
      this.completionTokens = 0;
      this.neurons = 0;
      this.errors = 0;
      this.totalLatencyMs = 0;
    }
  }

  hasBudget(estimatedExtraNeurons = 0): boolean {
    this.rollIfNewDay();
    return this.neurons + estimatedExtraNeurons <= this.dailyNeuronBudget;
  }

  recordOk(promptTokens: number, completionTokens: number, neurons: number, latencyMs: number) {
    this.rollIfNewDay();
    this.requests++;
    this.promptTokens += promptTokens;
    this.completionTokens += completionTokens;
    this.neurons += neurons;
    this.totalLatencyMs += latencyMs;
  }

  recordError(latencyMs: number) {
    this.rollIfNewDay();
    this.requests++;
    this.errors++;
    this.totalLatencyMs += latencyMs;
  }

  snapshot() {
    this.rollIfNewDay();
    return {
      dayUtc: this.dayKey,
      requests: this.requests,
      promptTokens: this.promptTokens,
      completionTokens: this.completionTokens,
      estimatedNeurons: Number(this.neurons.toFixed(2)),
      dailyNeuronBudget: this.dailyNeuronBudget,
      errors: this.errors,
      failureRate: this.requests ? Number(((this.errors * 100) / this.requests).toFixed(2)) : 0,
      avgLatencyMs: this.requests ? Math.round(this.totalLatencyMs / this.requests) : 0,
    };
  }
}

// ---------- Provider HTTP Implementations ----------

export class CloudflareWorkersAiProvider implements AiProvider {
  readonly name = 'cloudflare';
  readonly model: string;
  private readonly accountId: string;
  private readonly apiToken: string;

  constructor(accountId: string, apiToken: string, model = '@cf/ibm-granite/granite-4.0-h-micro') {
    this.accountId = accountId;
    this.apiToken = apiToken;
    this.model = model;
  }

  async generate(req: AiRequest): Promise<AiResponse> {
    const start = Date.now();
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt },
        ],
        max_tokens: req.maxTokens ?? 120,
        temperature: req.temperature ?? 0.3,
      }),
      signal: AbortSignal.timeout(req.timeoutMs ?? 4500),
    });

    if (!res.ok) throw Error(`Cloudflare AI HTTP ${res.status}`);
    const data = (await res.json()) as {
      result?: {
        response?: string | Record<string, unknown>;
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; neurons?: number };
      };
    };
    const rawResponse = data.result?.response;
    const chatContent = data.result?.choices?.[0]?.message?.content;
    const rawText =
      typeof rawResponse === 'string'
        ? rawResponse
        : rawResponse !== undefined && rawResponse !== null
          ? JSON.stringify(rawResponse)
          : typeof chatContent === 'string'
            ? chatContent
            : '';
    const cleaned = req.jsonMode
      ? rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
      : rawText.trim();
    const text = cleaned;
    if (!text) throw Error('Empty Cloudflare AI response');

    const promptTokens = data.result?.usage?.prompt_tokens ?? approxTokens(req.system + req.prompt);
    const completionTokens = data.result?.usage?.completion_tokens ?? approxTokens(text);
    const reportedNeurons = data.result?.usage?.neurons;
    const estimatedNeurons =
      typeof reportedNeurons === 'number' && Number.isFinite(reportedNeurons)
        ? Number(reportedNeurons.toFixed(4))
        : estimateCloudflareNeurons(this.model, promptTokens, completionTokens);
    return {
      text,
      provider: this.name,
      model: this.model,
      promptTokens,
      completionTokens,
      estimatedNeurons,
      latencyMs: Date.now() - start,
    };
  }
}

export class GroqProvider implements AiProvider {
  readonly name = 'groq';
  readonly model: string;
  private readonly apiKey: string;

  constructor(apiKey: string, model = 'llama-3.1-8b-instant') {
    this.apiKey = apiKey;
    this.model = model;
  }

  async generate(req: AiRequest): Promise<AiResponse> {
    const start = Date.now();
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt },
        ],
        max_tokens: req.maxTokens ?? 160,
        temperature: req.temperature ?? 0.2,
        ...(req.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(req.timeoutMs ?? 4500),
    });

    if (!res.ok) throw Error(`Groq API HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = String(data.choices?.[0]?.message?.content ?? '').trim();
    if (!text) throw Error('Empty Groq response');

    return {
      text,
      provider: this.name,
      model: this.model,
      promptTokens: data.usage?.prompt_tokens ?? approxTokens(req.system + req.prompt),
      completionTokens: data.usage?.completion_tokens ?? approxTokens(text),
      estimatedNeurons: 0,
      latencyMs: Date.now() - start,
    };
  }
}

export class GeminiProvider implements AiProvider {
  readonly name = 'gemini';
  readonly model: string;
  private readonly apiKey: string;

  constructor(apiKey: string, model = 'gemini-2.5-flash-lite') {
    this.apiKey = apiKey;
    this.model = model;
  }

  async generate(req: AiRequest): Promise<AiResponse> {
    const start = Date.now();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ parts: [{ text: req.prompt }] }],
        generationConfig: {
          maxOutputTokens: req.maxTokens ?? 160,
          temperature: req.temperature ?? 0.2,
          ...(req.jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal: AbortSignal.timeout(req.timeoutMs ?? 5000),
    });

    if (!res.ok) throw Error(`Gemini API HTTP ${res.status}`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text = String(data.candidates?.[0]?.content?.parts?.[0]?.text ?? '').trim();
    if (!text) throw Error('Empty Gemini response');

    return {
      text,
      provider: this.name,
      model: this.model,
      promptTokens: data.usageMetadata?.promptTokenCount ?? approxTokens(req.system + req.prompt),
      completionTokens: data.usageMetadata?.candidatesTokenCount ?? approxTokens(text),
      estimatedNeurons: 0,
      latencyMs: Date.now() - start,
    };
  }
}

// ---------- Provider-Independent AI Gateway ----------

export class AiGatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiGatewayError';
  }
}

export interface AiGatewayOptions {
  providers: AiProvider[];
  dailyNeuronBudget?: number;
  maxRetriesPerProvider?: number;
  circuitFailureThreshold?: number;
  circuitCooldownMs?: number;
  usageSink?: AiUsageSink;
  quotaStore?: QuotaStore;
  nowFn?: () => number;
}

export class AiGateway {
  private readonly providers: AiProvider[];
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly quota: DailyQuotaTracker;
  private readonly maxRetries: number;
  private readonly usageSink?: AiUsageSink;
  private readonly quotaStore?: QuotaStore;

  constructor(options: AiGatewayOptions) {
    this.providers = options.providers;
    this.quota = new DailyQuotaTracker(options.dailyNeuronBudget ?? 9500, options.nowFn);
    this.maxRetries = options.maxRetriesPerProvider ?? 1;
    this.usageSink = options.usageSink;
    this.quotaStore = options.quotaStore;
    for (const p of this.providers) {
      this.breakers.set(
        p.name,
        new CircuitBreaker(
          options.circuitFailureThreshold ?? 3,
          options.circuitCooldownMs ?? 30_000,
          options.nowFn,
        ),
      );
    }
  }

  get hasProviders(): boolean {
    return this.providers.length > 0;
  }

  metrics() {
    return {
      configuredProviders: this.providers.map((p) => ({
        name: p.name,
        model: p.model,
        circuit: this.breakers.get(p.name)?.currentState ?? 'closed',
      })),
      quota: this.quota.snapshot(),
    };
  }

  async generate(req: AiRequest): Promise<AiResponse> {
    if (this.providers.length === 0) {
      throw new AiGatewayError('No AI providers configured');
    }

    let lastErr: unknown = null;

    for (const provider of this.providers) {
      const breaker = this.breakers.get(provider.name)!;
      if (!breaker.canExecute()) {
        await this.usageSink?.record({
          task: req.task,
          provider: provider.name,
          model: provider.model,
          promptTokens: 0,
          completionTokens: 0,
          estimatedNeurons: 0,
          latencyMs: 0,
          status: 'circuit_open',
        });
        continue;
      }

      if (provider.name === 'cloudflare') {
        const dayUtc = this.quota.currentDayUtc;
        if (this.quotaStore) {
          try {
            this.quota.syncUsed(await this.quotaStore.getUsed(dayUtc));
          } catch {
            // Fall back to local in-memory counter on transient Redis hiccup.
          }
        }
        if (!this.quota.hasBudget(1)) {
          await this.usageSink?.record({
            task: req.task,
            provider: provider.name,
            model: provider.model,
            promptTokens: 0,
            completionTokens: 0,
            estimatedNeurons: 0,
            latencyMs: 0,
            status: 'quota_skip',
          });
          continue;
        }
      }

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const start = Date.now();
        try {
          const res = await provider.generate(req);
          breaker.recordSuccess();
          this.quota.recordOk(res.promptTokens, res.completionTokens, res.estimatedNeurons, res.latencyMs);
          if (provider.name === 'cloudflare' && this.quotaStore && res.estimatedNeurons > 0) {
            try {
              const totalUsed = await this.quotaStore.add(this.quota.currentDayUtc, res.estimatedNeurons);
              this.quota.syncUsed(totalUsed);
            } catch {
              // Local counter already updated.
            }
          }
          await this.usageSink?.record({
            task: req.task,
            provider: res.provider,
            model: res.model,
            promptTokens: res.promptTokens,
            completionTokens: res.completionTokens,
            estimatedNeurons: res.estimatedNeurons,
            latencyMs: res.latencyMs,
            status: 'ok',
          });
          return res;
        } catch (err) {
          lastErr = err;
          const elapsed = Date.now() - start;
          this.quota.recordError(elapsed);
          breaker.recordFailure();
          await this.usageSink?.record({
            task: req.task,
            provider: provider.name,
            model: provider.model,
            promptTokens: 0,
            completionTokens: 0,
            estimatedNeurons: 0,
            latencyMs: elapsed,
            status: 'error',
            errorCode: err instanceof Error ? err.message.slice(0, 60) : 'unknown',
          });
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, 150 * 2 ** attempt).unref());
          }
        }
      }
    }

    throw new AiGatewayError(
      lastErr instanceof Error ? lastErr.message : 'All AI providers unavailable or quota exhausted',
    );
  }
}

export function createAiGatewayFromEnv(
  env: Record<string, string | undefined> = process.env,
  usageSink?: AiUsageSink,
  quotaStore?: QuotaStore,
): AiGateway {
  const providers: AiProvider[] = [];
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    providers.push(
      new CloudflareWorkersAiProvider(
        env.CLOUDFLARE_ACCOUNT_ID,
        env.CLOUDFLARE_API_TOKEN,
        env.CLOUDFLARE_MODEL || undefined,
      ),
    );
  }
  if (env.GROQ_API_KEY) {
    providers.push(new GroqProvider(env.GROQ_API_KEY, env.GROQ_MODEL || undefined));
  }
  if (env.GEMINI_API_KEY) {
    providers.push(new GeminiProvider(env.GEMINI_API_KEY, env.GEMINI_MODEL || undefined));
  }
  const budget = Number(env.AI_DAILY_NEURON_BUDGET ?? 9500);
  return new AiGateway({
    providers,
    dailyNeuronBudget: Number.isInteger(budget) && budget > 0 ? budget : 9500,
    usageSink,
    quotaStore,
  });
}
