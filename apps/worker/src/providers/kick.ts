import { createKickApi, type KickApi, type KickStream } from '@spotted/core/platforms/kick-api';
import type { LiveStream } from '@spotted/core/types';
import { CategoryProvider, type CategoryProviderOptions } from './category-provider.js';

export { createKickApi, type KickApi, type KickStream };

export class KickProvider extends CategoryProvider<KickStream> {
  constructor(options: CategoryProviderOptions<KickStream>) {
    super('kick', options);
  }

  protected toLiveStream(stream: KickStream): LiveStream {
    return toLiveStream(stream);
  }
}

export function toLiveStream(s: KickStream): LiveStream {
  const startedAt = new Date(s.started_at);
  return {
    platform: 'kick',
    streamId: s.id,
    channelId: String(s.broadcaster_user.id),
    channelName: s.broadcaster_user.username,
    channelUrl: `https://kick.com/${s.channel.slug}`,
    title: s.title,
    categoryName: s.category?.name || null,
    language: s.language_code || null,
    viewerCount: s.viewer_count,
    startedAt: Number.isNaN(startedAt.getTime()) ? new Date() : startedAt,
    thumbnailUrl: s.thumbnail || null,
  };
}
