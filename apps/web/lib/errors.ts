import 'server-only';
import { getTranslations } from 'next-intl/server';
import { errorMessage } from '@spotted/core/lib/errors';
import type { WordRuleError } from '@spotted/core/storage/games';
import type { AccountAgeBlock } from '@spotted/core/storage/users';

type Values = Record<string, string | number>;

/** A message from the `Errors` namespace in the visitor's language. */
export async function errorText(key: string, values?: Values): Promise<string> {
  return (await getTranslations('Errors'))(key, values);
}

export const accountAgeText = (block: AccountAgeBlock) => errorText(`account.${block.code}`, block.params);

/**
 * What the user sees for a caught error: ours by its name and code, in their language. Anything
 * else is unexpected and stays as the library wrote it (secrets redacted).
 */
export async function userError(err: unknown): Promise<string> {
  if (err instanceof Error) {
    if (err.name === 'WordRuleError') {
      const { code, params } = err as WordRuleError;
      return errorText(`word.${code}`, params);
    }
    if (err.name === 'PlanLimitError') return errorText('planLimit');
    if (err.name === 'GameExistsError') return errorText('gameExists');
    if (err.name === 'GuildTakenError') return errorText('guildTaken');
    if (err.name === 'SteamAppNotFoundError') return errorText('steamNotFound');
  }
  return errorMessage(err);
}
