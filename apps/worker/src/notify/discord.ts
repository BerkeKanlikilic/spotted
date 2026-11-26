import { logger } from '@spotted/core/lib/logger';
import { sleep as realSleep } from '@spotted/core/lib/sleep';
import type { LiveStream, Platform } from '@spotted/core/types';

// Unknown platforms (e.g. a future provider) fall back to a neutral style.
const PLATFORM_STYLE: Partial<Record<Platform, { label: string; color: number }>> = {
  twitch: { label: 'Twitch', color: 0x9146ff },
  kick: { label: 'Kick', color: 0x53fc18 },
};
const DEFAULT_COLOR = 0x99aab5;

const MAX_RETRY_AFTER_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface DiscordEmbed {
  title: string;
  url: string;
  color: number;
  author: { name: string; url: string };
  fields: { name: string; value: string; inline: boolean }[];
  footer: { text: string };
  timestamp: string;
  thumbnail?: { url: string };
}

// Discord embed limits: https://discord.com/developers/docs/resources/message#embed-object-embed-limits
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function buildEmbed(stream: LiveStream, gameName: string): DiscordEmbed {
  const style = PLATFORM_STYLE[stream.platform];
  return {
    title: clip(stream.title.trim() || '(untitled stream)', 256),
    url: stream.channelUrl,
    color: style?.color ?? DEFAULT_COLOR,
    author: { name: clip(stream.channelName, 256), url: stream.channelUrl },
    fields: [
      { name: 'Platform', value: style?.label ?? stream.platform, inline: true },
      { name: 'Viewers', value: String(stream.viewerCount), inline: true },
      { name: 'Language', value: stream.language ?? 'unknown', inline: true },
      { name: 'Category', value: clip(stream.categoryName ?? 'unknown', 1024), inline: true },
    ],
    footer: { text: clip(gameName, 2048) },
    timestamp: stream.startedAt.toISOString(),
    ...(stream.thumbnailUrl && { thumbnail: { url: stream.thumbnailUrl } }),
  };
}

export interface DiscordNotifierOptions {
  webhookUrl: string;
  /** Minimum spacing between messages to this webhook. */
  minIntervalMs?: number;
  /** Total attempts per message when Discord answers 429. */
  maxAttempts?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Discord webhook: the ops channel (heartbeat, notices) and `pnpm test:discord`. */
export class DiscordNotifier {
  private readonly url: string;
  private readonly minIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: DiscordNotifierOptions) {
    const url = new URL(options.webhookUrl);
    url.searchParams.set('wait', 'true'); // 200 + message on success instead of 204
    this.url = url.toString();
    this.minIntervalMs = options.minIntervalMs ?? 1500;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? realSleep;
    this.now = options.now ?? Date.now;
  }

  notify(stream: LiveStream, game: { name: string }): Promise<void> {
    return this.enqueue({ embeds: [buildEmbed(stream, game.name)] });
  }

  /** A plain text message (e.g. the daily heartbeat), with the same spacing and 429 handling. */
  sendText(content: string): Promise<void> {
    return this.enqueue({ content: clip(content, 2000) });
  }

  // Serialize sends so spacing holds even if callers don't await each other.
  private enqueue(message: { content?: string; embeds?: DiscordEmbed[] }): Promise<void> {
    const run = this.queue.then(() => this.send(message));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async send(message: { content?: string; embeds?: DiscordEmbed[] }): Promise<void> {
    const body = JSON.stringify({
      username: 'Spotted',
      allowed_mentions: { parse: [] }, // stream titles must never ping @everyone
      ...message,
    });

    for (let attempt = 1; ; attempt++) {
      await this.sleep(this.lastSentAt + this.minIntervalMs - this.now());

      let res: Response;
      try {
        res = await this.fetch(this.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        throw new Error(`Discord webhook unreachable: ${describeNetworkError(err)}`);
      } finally {
        this.lastSentAt = this.now();
      }

      if (res.ok) return;

      if (res.status === 429 && attempt < this.maxAttempts) {
        const waitMs = await retryAfterMs(res);
        if (waitMs > MAX_RETRY_AFTER_MS) {
          throw new Error(`Discord rate limit too long (${Math.round(waitMs / 1000)}s); will retry next cycle`);
        }
        logger.warn({ waitMs, attempt }, 'Discord rate limited, waiting');
        await this.sleep(waitMs);
        continue;
      }

      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`Discord webhook returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }
  }
}

async function retryAfterMs(res: Response): Promise<number> {
  const body = (await res.json().catch(() => null)) as { retry_after?: unknown } | null;
  const seconds =
    typeof body?.retry_after === 'number' ? body.retry_after : Number(res.headers.get('retry-after'));
  return (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000) + 250;
}

function describeNetworkError(err: unknown): string {
  const cause = (err as { cause?: { code?: string } } | null)?.cause;
  const code = cause?.code ?? (err as { name?: string } | null)?.name ?? 'unknown error';
  const blocked = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'TimeoutError'];
  return blocked.includes(code)
    ? `${code} — discord.com may be blocked on this network (e.g. in Turkey); use a VPN or HTTPS_PROXY, see README`
    : code;
}
