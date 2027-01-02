import { translate, type Lang, type MessageKey } from '../i18n';
import { BridgeError } from '../protocol/bridge';

/**
 * Host refusals carry "reason|detail" (config_service.hpp). Known reasons are
 * translated (e.g. "on_air" -> "방송·녹화 중에는 할 수 없습니다…"); anything
 * else is shown as "code: message".
 */
export function describeError(lang: Lang, e: unknown): string {
  if (!(e instanceof BridgeError)) return String(e);
  const bar = e.message.indexOf('|');
  if (bar > 0) {
    // A refused server address gets its own sentence: the field name alone tells a user nothing.
    const key = (e.message === 'invalid|server' ? 'reason.invalid_server' : `reason.${e.message.slice(0, bar)}`) as MessageKey;
    const text = translate(lang, key, { d: e.message.slice(bar + 1) });
    if (text !== key) return text;
  }
  return `${e.code}: ${e.message}`;
}
