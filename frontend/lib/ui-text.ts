/**
 * Translations for module pages (UI-003..UI-007). Pages write English text and
 * call tx('...'); the dictionary in ui-dict.ts maps it to zh-CN, zh-TW, ko and
 * ru. Missing entries fall back to English. Machine-drafted: have native
 * speakers review before release.
 */
import { useCallback } from 'react';
import { useSession } from './session';
import { UI_DICT } from './ui-dict';

export type Tx = (en: string, vars?: Record<string, string | number>) => string;

export function txFor(lang: string, en: string, vars?: Record<string, string | number>): string {
  const row = UI_DICT[en];
  let s = (lang !== 'en' && row && row[lang as keyof typeof row]) || en;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

export function useTx(): Tx {
  const { lang } = useSession();
  return useCallback((en: string, vars?: Record<string, string | number>) => txFor(lang, en, vars), [lang]);
}
