'use server';
import { revalidatePath } from 'next/cache';
import { getLocale } from 'next-intl/server';
import { connectGuild, saveChannels, sendTestAlert, type ChannelPick, type TestResult } from '@spotted/core/onboarding';
import { accountAgeCheck } from '@spotted/core/storage/users';
import { parseSteamAppRef, resolveSteamGame, suggestMatching } from '@spotted/core/steam/resolve';
import { discordBot, signedInUserGuilds } from '@/lib/discord';
import { webEnv } from '@/lib/env';
import { accountAgeText, errorText, userError } from '@/lib/errors';
import { isLocale } from '@/lib/locale';
import { tooFast, withinLimit } from '@/lib/rate-limit';
import { requireWorkspace } from '@/lib/session';
import { twitchCatalog } from '@/lib/readiness';
import { steam } from '@/lib/steam';

export type ActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false, error }) as const;
const failWith = async (key: string) => fail(await errorText(key));

export interface GamePreview {
  steamAppId: number;
  name: string;
  headerImage: string | null;
  note: string | null;
  keywords: string[];
  aliases: string[];
  generic: string[];
}

/** Step 1: what the pasted Steam URL / app id is, with suggested keywords and aliases. */
export async function previewGame(input: string): Promise<ActionResult<GamePreview>> {
  const { user } = await requireWorkspace();
  if (!withinLimit(user.id, 'heavy')) return fail(await tooFast());
  const appId = parseSteamAppRef(input);
  if (!appId) return failWith('steamRef');
  try {
    const game = await resolveSteamGame(steam(), appId);
    const suggestions = suggestMatching(game.name);
    return { ok: true, data: { ...game, note: game.note ?? null, ...suggestions } };
  } catch (err) {
    return fail(await userError(err));
  }
}

/** Step 1: track the game in this workspace with the keywords and aliases the user kept. */
export async function addGameToWorkspace(input: { steamAppId: number; keywords: string[]; aliases: string[] }): Promise<ActionResult> {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'heavy')) return fail(await tooFast());
  const tooNew = accountAgeCheck(user.discordCreatedAt, webEnv().MIN_ACCOUNT_AGE_DAYS);
  if (tooNew) return fail(await accountAgeText(tooNew));
  try {
    const game = await resolveSteamGame(steam(), input.steamAppId); // never trust the client's name
    const lists = { keywords: input.keywords.length > 0 ? input.keywords : suggestMatching(game.name).keywords, aliases: input.aliases };
    await scope.checkWords(game.name, lists, twitchCatalog());
    const tracker = await scope.addGame({ steamAppId: game.steamAppId, name: game.name, keywords: lists.keywords, mode: 'alert' });
    await scope.setWordLists(tracker.id, lists);
    // Whoever sets the game up reads this language: the bot starts in it (Settings changes it).
    const locale = await getLocale();
    if (isLocale(locale)) await scope.setLanguage(locale);
  } catch (err) {
    return fail(await userError(err));
  }
  revalidatePath('/onboarding');
  return { ok: true, data: null };
}

/** Step 3: link a server the bot is in (re-checked now: the user manages it, the bot is there). */
export async function connectServer(guildId: string): Promise<ActionResult> {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'heavy')) return fail(await tooFast());
  const bot = discordBot();
  if (!bot) return failWith('noBot');
  try {
    const result = await connectGuild(scope, { guildId, userGuilds: await signedInUserGuilds(user.id), bot });
    if (!result.ok) return failWith(`connect.${result.reason}`);
  } catch (err) {
    return fail(await userError(err));
  }
  revalidatePath('/onboarding');
  return { ok: true, data: null };
}

/** Step 4: where the moderation queue and the shares go. */
export async function saveChannelPicks(pick: ChannelPick): Promise<ActionResult> {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'heavy')) return fail(await tooFast());
  const bot = discordBot();
  if (!bot) return failWith('noBot');
  try {
    const result = await saveChannels(scope, bot, pick);
    if (!result.ok) return failWith(`channels.${result.reason}`);
  } catch (err) {
    return fail(await userError(err));
  }
  revalidatePath('/onboarding');
  return { ok: true, data: null };
}

/** Step 5: a sample share in every share channel and a sample item with working buttons. */
export async function sendTest(): Promise<ActionResult<TestResult>> {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'heavy')) return fail(await tooFast());
  const bot = discordBot();
  if (!bot) return failWith('noBot');
  try {
    const result = await sendTestAlert(scope, bot);
    revalidatePath('/onboarding');
    const failed = await Promise.all(result.failed.map(async (f) => (f.code ? { ...f, error: await errorText(`test.${f.code}`) } : f)));
    return { ok: true, data: { ...result, failed } };
  } catch (err) {
    return fail(await userError(err));
  }
}
