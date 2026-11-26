import { botLanguage, type BotLanguage } from '@spotted/core/discord/messages';
import type { Platform } from '@spotted/core/types';
import type { CategoryNotice } from '../core/poller.js';

export { createReadinessApis, type ReadinessCredentials } from '@spotted/core/readiness/apis';

const LABEL: Record<Platform, string> = { twitch: 'Twitch', kick: 'Kick' };

const TEXT: Record<BotLanguage, { and: string; complete: string; missing: (names: string) => string; appeared: (game: string, label: string, name: string, rest: string) => string }> = {
  en: {
    and: ' and ',
    complete: 'Tracking is now complete.',
    missing: (names) => `${names} still has no category, so there it is found by title only.`,
    appeared: (game, label, name, rest) => `🎉 **${game}** now has a ${label} category${name}. Every stream in it is tracked from now on, whatever its title. ${rest}`,
  },
  tr: {
    and: ' ve ',
    complete: 'Takip artık tamam.',
    missing: (names) => `Henüz kategorisi olmayan platformlar: ${names}. Oralarda yayınlar yalnızca başlıktan bulunur.`,
    appeared: (game, label, name, rest) => `🎉 Yeni kategori! Oyun: **${game}** • Platform: ${label}${name}. Bundan sonra içindeki her yayın, başlığı ne olursa olsun takip edilir. ${rest}`,
  },
};

/** The one Discord message sent when an alert game's category appears. */
export function categoryNoticeText(notice: CategoryNotice, language?: string): string {
  const text = TEXT[botLanguage(language)];
  const label = LABEL[notice.platform] ?? notice.platform;
  const name = notice.categoryName ? ` (“${notice.categoryName}”)` : '';
  const rest = notice.stillMissing.length === 0 ? text.complete : text.missing(notice.stillMissing.map((p) => LABEL[p] ?? p).join(text.and));
  return text.appeared(notice.game.name, label, name, rest);
}
