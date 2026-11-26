// Side-effect module: loads the repo root's .env (see @spotted/core/lib/load-env) and tells scripts where
// the worker's own files live (CSV lists, reports/). Import it before anything that reads process.env.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '@spotted/core/lib/load-env';

// This file lives in apps/worker/src/config/ under tsx, and in apps/worker/dist/src/config/ when compiled.
const here = path.dirname(fileURLToPath(import.meta.url));
const compiled = path.basename(path.resolve(here, '../..')) === 'dist';
/** apps/worker: watchlist.csv, aliases.csv and reports/ are resolved against it. */
export const projectRoot = path.resolve(here, compiled ? '../../..' : '../..');
