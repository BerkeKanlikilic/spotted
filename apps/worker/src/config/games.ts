// The example game `pnpm check:providers` probes for (its category, and title matches in the
// fallback categories). Not seeded: tracking lives in the database (WorkspaceGame), edited from
// the CLI or the dashboard. Change it to probe for your own game.
export interface GameDefinition {
  steamAppId: number;
  name: string;
  /** Title keywords (case, accents, punctuation and spacing are ignored — see @spotted/core/matcher). */
  keywords: string[];
}

export const GAME: GameDefinition = {
  steamAppId: 4915690,
  name: 'Next Station is...',
  keywords: ['next station is', 'nextstationis', 'next station'],
};
