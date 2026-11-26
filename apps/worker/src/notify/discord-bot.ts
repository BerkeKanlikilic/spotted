import { Client, ComponentType, GatewayDispatchEvents, InteractionType, MessageFlags } from '@discordjs/core';
import { REST } from '@discordjs/rest';
import { WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import type { ClickContext, ClickResult } from '../coverage/moderation.js';
import type { CoverageChannel } from '../coverage/publisher.js';
import type { OutgoingMessage } from '@spotted/core/discord/messages';

/**
 * The Discord bot: REST for posting/editing coverage messages, and a Gateway connection (no
 * intents needed) that delivers button clicks — so the worker needs no public HTTP endpoint.
 * @discordjs/rest queues per route and waits out rate limits; @discordjs/ws reconnects/resumes.
 */
export class DiscordBot implements CoverageChannel {
  private readonly rest: REST;
  private gateway: WebSocketManager | undefined;

  constructor(
    private readonly token: string,
    private readonly logger: Logger,
  ) {
    this.rest = new REST({ version: '10', timeout: 15_000 }).setToken(token);
  }

  async send(channelId: string, message: OutgoingMessage): Promise<{ messageId: string }> {
    const sent = (await this.rest.post(`/channels/${channelId}/messages`, { body: message })) as { id: string };
    return { messageId: sent.id };
  }

  async edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<void> {
    await this.rest.patch(`/channels/${channelId}/messages/${messageId}`, { body: message });
  }

  /** Guilds the bot is in, with their text channels — for `pnpm discord:channels`. */
  async listChannels(): Promise<{ guild: { id: string; name: string }; channels: { id: string; name: string }[] }[]> {
    const guilds = (await this.rest.get('/users/@me/guilds')) as { id: string; name: string }[];
    const result = [];
    for (const guild of guilds) {
      const channels = (await this.rest.get(`/guilds/${guild.id}/channels`)) as { id: string; name: string; type: number }[];
      result.push({
        guild: { id: guild.id, name: guild.name },
        channels: channels.filter((c) => c.type === 0 || c.type === 5).map((c) => ({ id: c.id, name: c.name })),
      });
    }
    return result;
  }

  /** Connects to the Gateway and routes moderation button clicks to `onClick`. */
  async listen(onClick: (ctx: ClickContext) => Promise<ClickResult>): Promise<void> {
    const gateway = createGateway(this.token, this.rest, this.logger);
    const client = new Client({ rest: this.rest, gateway });
    client.on(GatewayDispatchEvents.InteractionCreate, async ({ data: interaction, api }) => {
      if (interaction.type !== InteractionType.MessageComponent || interaction.data.component_type !== ComponentType.Button) return;
      const user = interaction.member?.user ?? interaction.user;
      if (!user || !interaction.channel?.id) return;
      await answerClick(
        {
          id: interaction.id,
          applicationId: interaction.application_id,
          token: interaction.token,
          click: {
            customId: interaction.data.custom_id,
            channelId: interaction.channel.id,
            user: { id: user.id, name: user.global_name ?? user.username },
          },
        },
        {
          defer: (id, token) => api.interactions.deferMessageUpdate(id, token).then(() => undefined),
          editOriginal: (appId, token, message) => api.interactions.editReply(appId, token, message).then(() => undefined),
          followUp: (appId, token, content) =>
            api.interactions.followUp(appId, token, { content, flags: MessageFlags.Ephemeral }).then(() => undefined),
        },
        onClick,
        this.logger,
      );
    });
    client.once(GatewayDispatchEvents.Ready, ({ data }) => {
      this.logger.info({ bot: data.user.username }, 'Discord bot connected');
    });
    this.gateway = gateway;
    await gateway.connect();
  }

  async stop(): Promise<void> {
    await this.gateway?.destroy();
    this.gateway = undefined;
  }
}

/**
 * A Gateway connection that never takes the worker down. Fatal close codes (4004 "Authentication
 * failed" after a token reset, 4010–4014) are emitted as `error` events, and an unhandled `error`
 * event throws: on 2026-10-22 a reset token crashed the whole worker. The shard is already
 * destroyed by then, so the bot stays offline until the token is fixed and the worker restarted;
 * polling and YouTube keep running.
 */
export function createGateway(token: string, rest: REST, logger: Logger): WebSocketManager {
  const gateway = new WebSocketManager({ token, intents: 0, rest });
  gateway.on(WebSocketShardEvents.Error, (err, shardId) => {
    logger.error({ shardId, err: errorMessage(err) }, 'Discord gateway error; the bot may be offline until the worker restarts');
  });
  return gateway;
}

/** The interaction calls a click needs (a facade over @discordjs/core's `api.interactions`). */
export interface InteractionApi {
  /** Acknowledge now, update the message later (callback type 6). */
  defer(interactionId: string, token: string): Promise<void>;
  /** Edit the message the button is on (after a deferred update). */
  editOriginal(applicationId: string, token: string, message: OutgoingMessage): Promise<void>;
  /** A private note to the clicker (after a deferred update). */
  followUp(applicationId: string, token: string, content: string): Promise<void>;
}

/**
 * Acknowledges a click at once — Discord drops an interaction not answered within 3 s (10062), and
 * `moderate()` can take longer — then runs it and edits the message. During a deploy overlap both
 * workers get the click; only the one whose acknowledgement succeeds handles it (the other's
 * fails with 40060 "already acknowledged").
 */
export async function answerClick(
  interaction: { id: string; applicationId: string; token: string; click: ClickContext },
  api: InteractionApi,
  onClick: (ctx: ClickContext) => Promise<ClickResult>,
  logger: Logger,
): Promise<void> {
  try {
    await api.defer(interaction.id, interaction.token);
  } catch (err) {
    logger.warn({ err: errorMessage(err) }, 'button click not acknowledged (another worker may have taken it)');
    return;
  }
  try {
    const { reply, after } = await onClick(interaction.click);
    if (reply.type === 'update') await api.editOriginal(interaction.applicationId, interaction.token, reply.message);
    else await api.followUp(interaction.applicationId, interaction.token, reply.content);
    await after?.();
  } catch (err) {
    logger.error({ err: errorMessage(err) }, 'button click failed');
  }
}
