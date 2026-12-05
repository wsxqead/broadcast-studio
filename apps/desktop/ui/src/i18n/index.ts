import { createContext, useContext } from 'react';
import { ko } from './ko';
import { en } from './en';

export type MessageKey = keyof typeof ko;
export type Messages = Record<MessageKey, string>;
export type Lang = 'ko' | 'en';

const tables: Record<Lang, Messages> = { ko, en };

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
