import { REST } from '@discordjs/rest';
import { WebSocketShardEvents } from '@discordjs/ws';
import { describe, expect, it } from 'vitest';
import { logger, type Logger } from '@spotted/core/lib/logger';
import type { LiveStream } from '@spotted/core/types';
import { answerClick, createGateway } from '../src/notify/discord-bot.js';
import { buildEmbed, DiscordNotifier } from '../src/notify/discord.js';

const WEBHOOK = 'https://discord.com/api/webhooks/123/abc-DEF_token';

const stream = (overrides: Partial<LiveStream> = {}): LiveStream => ({
  platform: 'twitch',
  streamId: 's1',
  channelId: 'c1',
  channelName: 'Streamer',
  channelUrl: 'https://www.twitch.tv/streamer',
  title: 'Next Station is... first look',
  categoryName: 'Games + Demos',
  language: 'en',
  viewerCount: 12,
  startedAt: new Date('2026-10-16T10:00:00Z'),
  thumbnailUrl: 'https://example.com/thumb.jpg',
  ...overrides,
});

/** Fake clock + sleep: sleeping advances time instantly and is recorded. */
function fakeTime() {
  let t = 1_000_000;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      if (ms > 0) {
        sleeps.push(ms);
        t += ms;
      }
    },
    sleeps,
  };
}

function fakeFetch(responses: (() => Response)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    return next();
  }) as typeof fetch;
  return { fn, calls };
}

const ok = () => new Response('{"id":"1"}', { status: 200 });

describe('buildEmbed', () => {
  it('uses platform colour, fields, footer and thumbnail', () => {
    const embed = buildEmbed(stream(), 'Next Station is...');
    expect(embed).toMatchObject({
      title: 'Next Station is... first look',
      url: 'https://www.twitch.tv/streamer',
      color: 0x9146ff,
      author: { name: 'Streamer', url: 'https://www.twitch.tv/streamer' },
      footer: { text: 'Next Station is...' },
      thumbnail: { url: 'https://example.com/thumb.jpg' },
      timestamp: '2026-10-16T10:00:00.000Z',
    });
    expect(embed.fields.map((f) => [f.name, f.value])).toEqual([
      ['Platform', 'Twitch'],
      ['Viewers', '12'],
      ['Language', 'en'],
      ['Category', 'Games + Demos'],
    ]);
  });

  it('handles Kick, missing values and over-long titles', () => {
    const embed = buildEmbed(
      stream({ platform: 'kick', language: null, categoryName: null, thumbnailUrl: null, title: 'x'.repeat(300) }),
      'Game',
    );
    expect(embed.color).toBe(0x53fc18);
    expect(embed.title).toHaveLength(256);
    expect(embed.thumbnail).toBeUndefined();
    expect(embed.fields.find((f) => f.name === 'Language')?.value).toBe('unknown');
  });
});

describe('DiscordNotifier', () => {
  it('posts one embed with wait=true and mentions disabled', async () => {
    const time = fakeTime();
    const { fn, calls } = fakeFetch([ok]);
    await new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, ...time }).notify(stream(), { name: 'G' });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${WEBHOOK}?wait=true`);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds).toHaveLength(1);
  });

  it('spaces consecutive messages by minIntervalMs', async () => {
    const time = fakeTime();
    const { fn } = fakeFetch([ok, ok]);
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, minIntervalMs: 1500, ...time });
    await notifier.notify(stream(), { name: 'G' });
    await notifier.notify(stream({ streamId: 's2' }), { name: 'G' });
    expect(time.sleeps).toEqual([1500]);
  });

  it('honours retry_after on 429 and then succeeds', async () => {
    const time = fakeTime();
    const limited = () =>
      new Response(JSON.stringify({ message: 'rate limited', retry_after: 2.5, global: false }), {
        status: 429,
        headers: { 'Retry-After': '3' },
      });
    const { fn, calls } = fakeFetch([limited, ok]);
    await new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, ...time }).notify(stream(), { name: 'G' });
    expect(calls).toHaveLength(2);
    expect(time.sleeps[0]).toBe(2750); // 2.5s + 250ms buffer
  });

  it('throws on a non-retryable error so the sighting stays un-notified', async () => {
    const time = fakeTime();
    const { fn } = fakeFetch([() => new Response('{"message":"Unknown Webhook"}', { status: 404 })]);
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, ...time });
    await expect(notifier.notify(stream(), { name: 'G' })).rejects.toThrow(/HTTP 404/);
  });

  it('gives up after maxAttempts 429s', async () => {
    const time = fakeTime();
    const limited = () => new Response('{"retry_after":1}', { status: 429 });
    const { fn, calls } = fakeFetch([limited, limited]);
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, maxAttempts: 2, ...time });
    await expect(notifier.notify(stream(), { name: 'G' })).rejects.toThrow(/HTTP 429/);
    expect(calls).toHaveLength(2);
  });

  it('explains connection resets (Discord blocked) without leaking the webhook URL', async () => {
    const time = fakeTime();
    const reset = () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    };
    const { fn } = fakeFetch([reset]);
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, ...time });
    const error = await notifier.notify(stream(), { name: 'G' }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/ECONNRESET.*blocked/);
    expect((error as Error).message).not.toContain('abc-DEF_token');
  });
});

describe('DiscordNotifier.sendText', () => {
  it('posts plain content with mentions disabled, clipped to 2000 characters', async () => {
    const time = fakeTime();
    const { fn, calls } = fakeFetch([ok]);
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, fetch: fn, sleep: time.sleep, now: time.now });

    await notifier.sendText(`@everyone ${'x'.repeat(2500)}`);

    const body = JSON.parse(String(calls[0]?.init.body)) as { content: string; allowed_mentions: unknown; embeds?: unknown };
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toHaveLength(2000);
    expect(body.embeds).toBeUndefined();
  });
});

describe('answerClick', () => {
  const click = { customId: 'spotted:share:1', channelId: 'mod', user: { id: 'u1', name: 'mod' } };
  const interaction = { id: 'i1', applicationId: 'app', token: 'tok', click };
  const message = { content: 'done', embeds: [], components: [], allowed_mentions: { parse: [] as [] } };

  function fakeApi(deferFails = false) {
    const calls: string[] = [];
    return {
      calls,
      api: {
        defer: async () => {
          calls.push('defer');
          if (deferFails) throw new Error('[40060] Interaction has already been acknowledged.');
        },
        editOriginal: async (_app: string, _token: string, m: { content: string }) => void calls.push(`edit:${m.content}`),
        followUp: async (_app: string, _token: string, content: string) => void calls.push(`followUp:${content}`),
      },
    };
  }

  it('acknowledges before the slow work, then edits the message and runs the after-work', async () => {
    const { calls, api } = fakeApi();
    await answerClick(interaction, api, async () => {
      calls.push('moderate');
      return { reply: { type: 'update', message }, after: async () => void calls.push('after') };
    }, logger);
    expect(calls).toEqual(['defer', 'moderate', 'edit:done', 'after']);
  });

  it('sends a private follow-up for an ephemeral reply', async () => {
    const { calls, api } = fakeApi();
    await answerClick(interaction, api, async () => ({ reply: { type: 'ephemeral', content: 'nope' } }), logger);
    expect(calls).toEqual(['defer', 'followUp:nope']);
  });

  it('leaves a click another worker acknowledged alone', async () => {
    const { calls, api } = fakeApi(true);
    await answerClick(interaction, api, async () => {
      calls.push('moderate');
      return { reply: { type: 'ephemeral', content: 'x' } };
    }, logger);
    expect(calls).toEqual(['defer']);
  });
});

describe('createGateway', () => {
  it('logs a fatal gateway error (rejected token) instead of throwing it', () => {
    const errors: unknown[][] = [];
    const log = { error: (...args: unknown[]) => errors.push(args) } as unknown as Logger;
    const gateway = createGateway('reset-token', new REST(), log);
    expect(() => gateway.emit(WebSocketShardEvents.Error, new Error('Authentication failed'), 0)).not.toThrow();
    expect(errors).toEqual([[{ shardId: 0, err: 'Authentication failed' }, expect.stringContaining('Discord gateway error')]]);
  });
});
