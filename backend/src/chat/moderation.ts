export interface ModerationVerdict {
  safe: boolean;
  category: 'clean' | 'abuse' | 'hate' | 'spam';
  provider: string;
}

export class ModerationUnavailableError extends Error {
  constructor(message = 'Moderation service temporarily unavailable') {
    super(message);
    this.name = 'ModerationUnavailableError';
  }
}

export interface ModerationProvider {
  readonly name: string;
  check(text: string): Promise<ModerationVerdict>;
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;
const URL_RE = /(https?:\/\/|www\.|bit\.ly|t\.me\/)/i;

/**
 * Normalizes obfuscated text (zero-width chars, leetspeak, repeated characters, punctuation splitting)
 * before local English + Hinglish abuse checks.
 */
export function normalizeForModeration(input: string): string {
  return input
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .toLowerCase()
    .replaceAll('@', 'a')
    .replaceAll('0', 'o')
    .replaceAll('1', 'i')
    .replaceAll('!', 'i')
    .replaceAll('$', 's')
    .replaceAll('3', 'e')
    .replaceAll('5', 's')
    .replace(/([a-z])\1{2,}/g, '$1$1');
}

// Starter lexicon covering explicit English slurs/harassment & common Hinglish abuse.
// Uses word boundaries carefully to avoid cricket false positives (e.g., "shot", "pass", "class").
const ENGLISH_ABUSE_RE =
  /\b(fuck\w*|motherfuck\w*|bitch\w*|asshole\w*|bastard\w*|cunt\w*|dickhead\w*|shithead\w*|idiot\w*|moron\w*|loser\w*|kill yourself|kys|go die|rape\w*)\b/i;

const HINGLISH_ABUSE_RE =
  /\b(madarchod\w*|bhenchod\w*|behenchod\w*|mc|bc|chutiya\w*|chutiye\w*|bhosdike\w*|bhosdi\w*|harami\w*|kamina\w*|kamine\w*|gandu\w*|gaandu\w*|lodu\w*|lavde\w*|laude\w*|randi\w*|saala|kutte|kutta|chup sale)\b/i;

const SPACED_OBFUSCATION_PATTERNS = [
  'fuck',
  'bitch',
  'madarchod',
  'bhenchod',
  'chutiya',
  'bhosdike',
  'gandu',
];

function checkLocalRules(raw: string): ModerationVerdict {
  const normalized = normalizeForModeration(raw);
  const compact = normalized.replace(/[^a-z0-9]/g, '');

  // URL spam / phishing guard
  const urlCount = (raw.match(new RegExp(URL_RE.source, 'gi')) ?? []).length;
  if (urlCount >= 1 && /(free money|crypto|telegram|join now|betting|win cash)/i.test(normalized)) {
    return { safe: false, category: 'spam', provider: 'local-rules' };
  }

  // Excessive repetition spam (e.g., "aaaaaaaaaaaaaaaaa")
  if (/(.)\1{14,}/.test(raw)) {
    return { safe: false, category: 'spam', provider: 'local-rules' };
  }

  if (ENGLISH_ABUSE_RE.test(normalized) || HINGLISH_ABUSE_RE.test(normalized)) {
    return { safe: false, category: 'abuse', provider: 'local-rules' };
  }

  // Catch dot/space separated evasion like "f.u.c.k" or "b c"
  for (const term of SPACED_OBFUSCATION_PATTERNS) {
    if (compact.includes(term)) {
      return { safe: false, category: 'abuse', provider: 'local-rules' };
    }
  }

  return { safe: true, category: 'clean', provider: 'local-rules' };
}

/**
 * Two-tier fail-closed chat moderator:
 * 1) Local English + Hinglish rule & spam filter (0 tokens, <1 ms)
 * 2) Optional AI moderation provider (if configured)
 *
 * Throws ModerationUnavailableError when the AI provider fails so unmoderated text is NEVER broadcast.
 */
export class ChatModerator {
  private readonly aiProvider: ModerationProvider | null;

  constructor(aiProvider: ModerationProvider | null = null) {
    this.aiProvider = aiProvider;
  }

  get providerName(): string {
    return this.aiProvider ? `local-rules+${this.aiProvider.name}` : 'local-rules';
  }

  async moderate(text: string): Promise<ModerationVerdict> {
    const local = checkLocalRules(text);
    if (!local.safe) return local;

    if (!this.aiProvider) return local;

    try {
      const verdict = await this.aiProvider.check(text);
      if (typeof verdict?.safe !== 'boolean') {
        throw new ModerationUnavailableError('Invalid moderation provider response');
      }
      return verdict;
    } catch (err) {
      if (err instanceof ModerationUnavailableError) throw err;
      throw new ModerationUnavailableError(
        err instanceof Error ? err.message : 'Moderation provider unreachable',
      );
    }
  }
}
