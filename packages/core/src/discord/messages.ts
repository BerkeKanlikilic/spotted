// Discord messages for coverage items, built only from stored data: unfurling a live Twitch URL
// later shows "offline", and a deleted video unfurls to nothing.
import type { CoverageItem } from '@spotted/db';
import { moderationCustomId, type CoverageStatus, type ModerationAction } from '../coverage.js';

export interface DiscordEmbed {
  title: string;
  url: string;
  color: number;
  author: { name: string; url?: string };
  description?: string;
  fields: { name: string; value: string; inline: boolean }[];
  footer: { text: string };
  timestamp: string;
  image?: { url: string };
}

export interface MessageButton {
  type: 2;
  style: 1 | 2 | 3 | 4; // primary, secondary, success, danger
  label: string;
  custom_id: string;
}

export interface OutgoingMessage {
  content: string;
  embeds: DiscordEmbed[];
  components: { type: 1; components: MessageButton[] }[];
  /** Mentions render (`<@id>`, `<#id>`) but never ping — titles are user text. */
  allowed_mentions: { parse: [] };
}

type Item = Pick<
  CoverageItem,
  | 'id'
  | 'platform'
  | 'type'
  | 'url'
  | 'title'
  | 'creatorName'
  | 'thumbnailUrl'
  | 'viewers'
  | 'peakViewers'
  | 'language'
  | 'categoryName'
  | 'publishedAt'
  | 'matchSource'
  | 'matchedKeyword'
  | 'needsModeration'
  | 'status'
  | 'moderatedBy'
  | 'shareChannelId'
  | 'discoveredAt'
> & {
  /** The item's workspace decides the language; left out (older callers, fixtures) it is English. */
  workspace?: { language: string } | null;
};

const STYLE: Record<string, { label: string; color: number }> = {
  twitch: { label: 'Twitch', color: 0x9146ff },
  kick: { label: 'Kick', color: 0x53fc18 },
  youtube: { label: 'YouTube', color: 0xff0033 },
};
const DEFAULT_COLOR = 0x99aab5;

// Discord embed limits: https://discord.com/developers/docs/resources/message#embed-object-embed-limits
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
/** Strips Discord markdown and mention syntax from user text used in `content`. */
const plain = (s: string) => s.replace(/[*_~`|>@#<]/g, '').trim();

/** Discord caches images by URL; a per-item query string makes it fetch this item's own picture. */
export function cacheBusted(url: string, at: Date): string {
  return `${url}${url.includes('?') ? '&' : '?'}v=${at.getTime()}`;
}

export const BOT_LANGUAGES = ['en', 'tr'] as const;
export type BotLanguage = (typeof BOT_LANGUAGES)[number];

/** Anything else stored or left out (a fixture without a workspace) reads as English. */
export const botLanguage = (language: string | null | undefined): BotLanguage => (language === 'tr' ? 'tr' : 'en');
const languageOf = (item: Pick<Item, 'workspace'>) => botLanguage(item.workspace?.language);

type ItemType = CoverageItem['type'];

interface Dictionary {
  numberLocale: string;
  match: Record<CoverageItem['matchSource'], string>;
  generic: string;
  fields: { platform: string; viewers: string; views: string; language: string; category: string; match: string; unknown: string };
  untitled: Record<ItemType, string>;
  buttons: Record<ModerationAction, string>;
  possible: (type: ItemType, game: string, creator: string, match: string) => string;
  who: { rule: string; worker: string; someone: string };
  result: {
    shared: (who: string, target: string) => string;
    silent: (who: string) => string;
    rejected: (who: string) => string;
    blocked: (who: string, creator: string) => string;
    status: (status: string) => string;
  };
  share: Record<ItemType, (creator: string, game: string) => string>;
  click: { notOurs: string; gone: string; wrongChannel: string };
  testTitle: (game: string) => string;
}

// Turkish suffixes depend on the name's sounds, so names are labelled ("Oyun: …"), never inflected.
const DICTIONARY: Record<BotLanguage, Dictionary> = {
  en: {
    numberLocale: 'en-US',
    match: {
      category: 'in the game’s own category',
      title: 'title names the game',
      alias: 'title uses an alias',
      description: 'description names the game',
      steam_link: 'description links the game’s Steam page',
      creator_stream: 'clipped during an approved stream of the game; it may show another game',
    },
    generic: ' ⚠️ generic name — check carefully',
    fields: { platform: 'Platform', viewers: 'Viewers', views: 'Views', language: 'Language', category: 'Category', match: 'Match', unknown: 'unknown' },
    untitled: { stream: '(untitled stream)', video: '(untitled video)', clip: '(untitled clip)' },
    buttons: { share: 'Approve & Share', silent: 'Approve Silently', reject: 'Reject', block: 'Block' },
    possible: (type, game, creator, match) => `🆕 Possible ${type} of **${game}** by **${creator}** — ${match}`,
    who: { rule: 'a block rule', worker: 'the worker', someone: 'someone' },
    result: {
      shared: (who, target) => `👍 Approved & Shared by ${who}${target}`,
      silent: (who) => `🤫 Approved silently by ${who}`,
      rejected: (who) => `👎 Rejected by ${who}`,
      blocked: (who, creator) => `⛔ Blocked by ${who} — ${creator} will not show up again`,
      status: (status) => `Status: ${status}`,
    },
    share: {
      stream: (creator, game) => `🔴 **${creator}** is streaming **${game}**`,
      video: (creator, game) => `▶️ **${creator}** made a video about **${game}**`,
      clip: (creator, game) => `🎬 New clip of **${game}** from **${creator}**`,
    },
    click: {
      notOurs: 'This button is not from Spotted.',
      gone: 'This coverage item no longer exists.',
      wrongChannel: 'This item is moderated in its game’s moderation channel only.',
    },
    testTitle: (game) => `[TEST] Playing ${game} — a sample from Spotted`,
  },
  tr: {
    numberLocale: 'tr-TR',
    match: {
      category: 'oyunun kendi kategorisinde',
      title: 'başlıkta oyunun adı geçiyor',
      alias: 'başlıkta takma ad kullanılıyor',
      description: 'açıklamada oyunun adı geçiyor',
      steam_link: 'açıklamada oyunun Steam sayfasına bağlantı var',
      creator_stream: 'oyunun onaylı bir yayını sırasında kliplendi; başka bir oyunu gösteriyor olabilir',
    },
    generic: ' ⚠️ yaygın bir ad, dikkatlice kontrol et',
    fields: { platform: 'Platform', viewers: 'İzleyici', views: 'Görüntülenme', language: 'Dil', category: 'Kategori', match: 'Eşleşme', unknown: 'bilinmiyor' },
    untitled: { stream: '(başlıksız yayın)', video: '(başlıksız video)', clip: '(başlıksız klip)' },
    buttons: { share: 'Onayla ve Paylaş', silent: 'Sessizce Onayla', reject: 'Reddet', block: 'Engelle' },
    possible: (type, game, creator, match) =>
      `🆕 ${{ stream: 'Olası yayın', video: 'Olası video', clip: 'Olası klip' }[type]} • Oyun: **${game}** • Kanal: **${creator}** — ${match}`,
    who: { rule: 'engelleme kuralı', worker: 'otomatik', someone: 'bilinmiyor' },
    result: {
      shared: (who, target) => `👍 Onaylandı ve paylaşıldı (${who})${target}`,
      silent: (who) => `🤫 Sessizce onaylandı (${who})`,
      rejected: (who) => `👎 Reddedildi (${who})`,
      blocked: (who, creator) => `⛔ Engellendi (${who}) — bu kanal bir daha görünmeyecek: ${creator}`,
      status: (status) => `Durum: ${status}`,
    },
    share: {
      stream: (creator, game) => `🔴 **${creator}** yayında! Oyun: **${game}**`,
      video: (creator, game) => `▶️ **${creator}** yeni bir video yayınladı. Oyun: **${game}**`,
      clip: (creator, game) => `🎬 Yeni klip! Oyun: **${game}** • Kanal: **${creator}**`,
    },
    click: {
      notOurs: 'Bu buton Spotted’a ait değil.',
      gone: 'Bu içerik artık yok.',
      wrongChannel: 'Bu içerik yalnızca oyunun moderasyon kanalından yönetilir.',
    },
    testTitle: (game) => `[TEST] Oyun: ${game} — Spotted’dan bir örnek`,
  },
};

/** The worker's private replies to a button click; the language is the item's, if there is one. */
export const clickNotice = (key: keyof Dictionary['click'], item?: Pick<Item, 'workspace'> | null): string => DICTIONARY[languageOf(item ?? {})].click[key];

/** The title of onboarding's sample item. */
export const testItemTitle = (language: string, game: string): string => DICTIONARY[botLanguage(language)].testTitle(game);

function matchText(item: Item, d: Dictionary): string {
  const keyword = item.matchedKeyword && item.matchSource !== 'steam_link' ? ` (“${item.matchedKeyword}”)` : '';
  const warning = item.needsModeration ? d.generic : '';
  return `${d.match[item.matchSource]}${keyword}${warning}`;
}

export function coverageEmbed(item: Item, gameName: string, opts: { withMatch: boolean }): DiscordEmbed {
  const d = DICTIONARY[languageOf(item)];
  const fmt = (n: number) => n.toLocaleString(d.numberLocale);
  const style = STYLE[item.platform];
  const audience = Math.max(item.viewers ?? 0, item.peakViewers ?? 0);
  const fields = [
    { name: d.fields.platform, value: style?.label ?? item.platform, inline: true },
    item.type === 'stream'
      ? { name: d.fields.viewers, value: fmt(audience), inline: true }
      : { name: d.fields.views, value: item.viewers === null ? d.fields.unknown : fmt(item.viewers), inline: true },
    { name: d.fields.language, value: item.language ?? d.fields.unknown, inline: true },
    ...(item.categoryName ? [{ name: d.fields.category, value: clip(item.categoryName, 1024), inline: true }] : []),
    ...(opts.withMatch ? [{ name: d.fields.match, value: clip(matchText(item, d), 1024), inline: false }] : []),
  ];
  return {
    title: clip(item.title.trim() || d.untitled[item.type], 256),
    url: item.url,
    color: style?.color ?? DEFAULT_COLOR,
    author: { name: clip(item.creatorName, 256) },
    fields,
    footer: { text: clip(gameName, 2048) },
    timestamp: item.publishedAt.toISOString(),
    ...(item.thumbnailUrl && { image: { url: cacheBusted(item.thumbnailUrl, item.discoveredAt) } }),
  };
}

const BUTTONS: { action: ModerationAction; style: MessageButton['style'] }[] = [
  { action: 'share', style: 3 },
  { action: 'silent', style: 1 },
  { action: 'reject', style: 2 },
  { action: 'block', style: 4 },
];

const NO_MENTIONS = { parse: [] } as { parse: [] };

/** The queue message: what was found, why it matched, and the four moderation buttons. */
export function moderationMessage(item: Item, gameName: string): OutgoingMessage {
  const d = DICTIONARY[languageOf(item)];
  return {
    content: d.possible(item.type, plain(gameName), plain(item.creatorName), matchText(item, d)),
    embeds: [coverageEmbed(item, gameName, { withMatch: true })],
    components: [
      {
        type: 1,
        components: BUTTONS.map((b) => ({ type: 2, style: b.style, label: d.buttons[b.action], custom_id: moderationCustomId(b.action, item.id) })),
      },
    ],
    allowed_mentions: NO_MENTIONS,
  };
}

/** `moderatedBy` → who, as Discord renders it. */
function who(moderatedBy: string | null, d: Dictionary): string {
  const [kind, id] = (moderatedBy ?? '').split(':');
  if (kind === 'discord' && id) return `<@${id}>`;
  if (kind === 'rule') return d.who.rule;
  if (kind === 'auto') return d.who.worker;
  return d.who.someone;
}

const RESULT: Partial<Record<CoverageStatus, (item: Item, d: Dictionary) => string>> = {
  approved_shared: (i, d) => d.result.shared(who(i.moderatedBy, d), i.shareChannelId ? ` → <#${i.shareChannelId}>` : ''),
  approved_silent: (i, d) => d.result.silent(who(i.moderatedBy, d)),
  rejected: (i, d) => d.result.rejected(who(i.moderatedBy, d)),
  blocked: (i, d) => d.result.blocked(who(i.moderatedBy, d), plain(i.creatorName)),
};

/** The queue message after moderation: the result line, no buttons. */
export function moderatedMessage(item: Item, gameName: string): OutgoingMessage {
  const d = DICTIONARY[languageOf(item)];
  const line = RESULT[item.status]?.(item, d) ?? d.result.status(item.status);
  return {
    content: line,
    embeds: [coverageEmbed(item, gameName, { withMatch: true })],
    components: [],
    allowed_mentions: NO_MENTIONS,
  };
}

/** The public post in the share channel. No bare URL in the text: Discord would unfurl it (a live Twitch URL later shows "offline"); the embed title links instead. */
export function shareMessage(item: Item, gameName: string): OutgoingMessage {
  const content = DICTIONARY[languageOf(item)].share[item.type](plain(item.creatorName), plain(gameName));
  return { content, embeds: [coverageEmbed(item, gameName, { withMatch: false })], components: [], allowed_mentions: NO_MENTIONS };
}

/** A plain text message (notices) through the bot. */
export function textMessage(content: string): OutgoingMessage {
  return { content: clip(content, 2000), embeds: [], components: [], allowed_mentions: NO_MENTIONS };
}
