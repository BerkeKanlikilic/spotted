import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
type Messages = { [key: string]: string | Messages };
const load = (locale: string) => JSON.parse(readFileSync(join(WEB, 'messages', `${locale}.json`), 'utf8')) as Messages;
const en = load('en');
const tr = load('tr');

function flatten(messages: Messages, prefix = ''): Map<string, string> {
  const flat = new Map<string, string>();
  for (const [key, value] of Object.entries(messages)) {
    if (typeof value === 'string') flat.set(`${prefix}${key}`, value);
    else for (const [k, v] of flatten(value, `${prefix}${key}.`)) flat.set(k, v);
  }
  return flat;
}

const flatEn = flatten(en);
const flatTr = flatten(tr);
const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]!))].sort();
const tags = (text: string) => [...new Set([...text.matchAll(/<(\w+)>/g)].map((m) => m[1]!))].sort();

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('message files', () => {
  it('have the same keys in English and Turkish', () => {
    expect([...flatTr.keys()].sort()).toEqual([...flatEn.keys()].sort());
  });

  it('use the same placeholders and tags in both languages', () => {
    for (const [key, text] of flatEn) {
      expect(placeholders(flatTr.get(key)!), key).toEqual(placeholders(text));
      expect(tags(flatTr.get(key)!), key).toEqual(tags(text));
    }
  });

  it('never use a straight apostrophe: ICU reads it as an escape', () => {
    for (const [key, text] of [...flatEn, ...flatTr]) expect(text.includes("'"), key).toBe(false);
  });

  it('are valid ICU in both languages', () => {
    for (const [locale, messages, flat] of [['en', en, flatEn], ['tr', tr, flatTr]] as const) {
      const errors: string[] = [];
      const t = createTranslator({ locale, messages, onError: (e) => errors.push(e.message) });
      for (const [key, text] of flat) {
        const values = Object.fromEntries(placeholders(text).map((p) => [p, 1]));
        const rich = Object.fromEntries(tags(text).map((tag) => [tag, (chunks: unknown) => chunks]));
        // Dynamic keys, so the typed signature can't help; the assertion is that nothing is reported.
        (t.rich as unknown as (k: string, v: object) => unknown)(key, { ...values, ...rich });
      }
      expect(errors).toEqual([]);
    }
  });
});

describe('translation keys used in the code', () => {
  const files = ['app', 'components', 'lib'].flatMap((dir) => sourceFiles(join(WEB, dir)));

  it('exist in the message files', () => {
    const missing: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const namespaces = new Map<string, Set<string>>();
      const remember = (name: string, namespace: string) => namespaces.set(name, (namespaces.get(name) ?? new Set()).add(namespace));
      for (const m of source.matchAll(/const (\w+) = (?:await )?(?:useTranslations|getTranslations)\('([\w.]+)'\)/g)) remember(m[1]!, m[2]!);
      for (const m of source.matchAll(/const \[([^\]]+)\] = await Promise\.all\(\[([^\]]+)\]\)/g)) {
        const names = m[1]!.split(',').map((s) => s.trim());
        [...m[2]!.matchAll(/(\w+)\((?:'([\w.]+)')?\)/g)].forEach((call, i) => {
          if (call[1] === 'getTranslations' && call[2]) remember(names[i]!, call[2]);
        });
      }
      for (const [name, wanted] of namespaces) {
        for (const m of source.matchAll(new RegExp(`\\b${name}(?:\\.rich)?\\('([\\w.-]+)'`, 'g'))) {
          if (![...wanted].some((namespace) => flatEn.has(`${namespace}.${m[1]}`))) missing.push(`${file}: ${name}('${m[1]}')`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('cover the codes core can return', () => {
    for (const key of ['Errors.connect.not-manager', 'Errors.connect.bot-missing', 'Errors.connect.taken', 'Errors.channels.no-game', 'Errors.channels.no-guild', 'Errors.channels.bad-channel', 'Errors.channels.no-share', 'Errors.test.no-channels', 'Errors.test.no-game', 'Errors.account.unknownAge', 'Errors.account.tooNew', 'Errors.word.keywordLimit', 'Errors.word.aliasLimit', 'Errors.word.keywordLength', 'Errors.word.aliasLength', 'Errors.word.noKeyword', 'Errors.word.notInName', 'Errors.word.tooCommon', 'Errors.word.otherGame']) {
      expect(flatEn.has(key), key).toBe(true);
    }
  });
});
