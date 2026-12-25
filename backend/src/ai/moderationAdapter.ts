import { z } from 'zod';
import {
  ModerationUnavailableError,
  type ModerationProvider,
  type ModerationVerdict,
} from '../chat/moderation.ts';
import type { AiGateway } from './gateway.ts';

const verdictSchema = z.object({
  safe: z.boolean(),
  category: z.enum(['clean', 'abuse', 'hate', 'spam']).default('clean'),
});

/**
 * Plugs the provider-independent AiGateway into ChatModerator.
 * Fails closed (throws ModerationUnavailableError) on outage or malformed JSON.
 */
export class AiGatewayModerationProvider implements ModerationProvider {
  readonly name = 'ai-gateway';
  private readonly gateway: AiGateway;

  constructor(gateway: AiGateway) {
    this.gateway = gateway;
  }

  async check(text: string): Promise<ModerationVerdict> {
    try {
      const res = await this.gateway.generate({
        task: 'moderation',
        system:
          'You are a strict cricket fan chat safety classifier covering English and Hinglish. Respond ONLY with JSON: {"safe": boolean, "category": "clean"|"abuse"|"hate"|"spam"}. Block profanity, slurs, harassment, threats, and betting/phishing spam.',
        prompt: JSON.stringify({ message: text }),
        maxTokens: 40,
        temperature: 0,
        timeoutMs: 3500,
        jsonMode: true,
      });
      const parsed = verdictSchema.parse(JSON.parse(res.text));
      return {
        safe: parsed.safe,
        category: parsed.safe ? 'clean' : parsed.category === 'clean' ? 'abuse' : parsed.category,
        provider: `${res.provider}:${res.model}`,
      };
    } catch (err) {
      throw new ModerationUnavailableError(
        err instanceof Error ? err.message : 'AI moderation unavailable',
      );
    }
  }
}
