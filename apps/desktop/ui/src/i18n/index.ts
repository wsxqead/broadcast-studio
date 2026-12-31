import { createContext, useContext } from 'react';
import { ko } from './ko';
import { en } from './en';
import { ja } from './ja';
import { zhCN } from './zh-cn';
import { zhTW } from './zh-tw';

export type MessageKey = keyof typeof ko;
export type Messages = Record<MessageKey, string>;
/** The supported languages, each under its own name. The id is also the document's lang attribute (fonts). */
export const LANGUAGES = [
  { id: 'ko', name: '한국어' },
  { id: 'en', name: 'English' },
  { id: 'ja', name: '日本語' },
  { id: 'zh-CN', name: '简体中文' },
  { id: 'zh-TW', name: '繁體中文' },
] as const;
export type Lang = (typeof LANGUAGES)[number]['id'];
export const LANG_IDS: readonly Lang[] = LANGUAGES.map((l) => l.id);
export const isLang = (v: unknown): v is Lang => LANG_IDS.includes(v as Lang);

const tables: Record<Lang, Messages> = { ko, en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW };

export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  let s = tables[lang][key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, String(v));
  return s;
}

export const LangContext = createContext<Lang>('ko');

export function useT(): (key: MessageKey, vars?: Record<string, string | number>) => string {
  const lang = useContext(LangContext);
  return (key, vars) => translate(lang, key, vars);
}

export function useLang(): Lang {
  return useContext(LangContext);
}

/** Platform texts by adapter id; the host's own (Korean) text is the fallback for an adapter without one. */
export function platformText(t: (key: MessageKey) => string, kind: 'name' | 'note', id: string, fallback: string): string {
  const key = `platform.${kind}.${id}` as MessageKey;
  const text = t(key);
  return text === key ? fallback : text;
}
