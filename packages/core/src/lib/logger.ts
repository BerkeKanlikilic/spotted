import { pino, type LevelWithSilent } from 'pino';
import './load-env.js';

// Read LOG_LEVEL directly (not via getEnv) so importing the logger never triggers full
// config validation — tests and scripts can log without a complete .env.
const LEVELS: readonly string[] = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];
const requested = process.env.LOG_LEVEL?.trim() ?? '';
const level = (LEVELS.includes(requested) ? requested : 'info') as LevelWithSilent;

const pretty = process.stdout.isTTY && !process.env.VITEST;

export const logger = pino({
  level,
  base: undefined,
  redact: {
    paths: ['*.clientSecret', '*.accessToken', '*.webhookUrl', '*.authorization'],
    censor: '[redacted]',
  },
  ...(pretty && {
    transport: {
      target: 'pino-pretty',
      options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
    },
  }),
});

export type Logger = typeof logger;
