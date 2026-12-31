import { describe, expect, it } from 'vitest';
import { LANGUAGES, translate, type MessageKey } from './index';
import { ko } from './ko';

const keys = Object.keys(ko) as MessageKey[];
const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join(' ');

describe('translations', () => {
  for (const { id } of LANGUAGES) {
    it(`${id}: every key has a text with the same placeholders`, () => {
      const wrong = keys.filter((k) => {
        const text = translate(id, k);
        return text === k || text.trim() === '' || holes(text) !== holes(translate('en', k));
      });
      expect(wrong).toEqual([]);
    });
    if (id !== 'ko')
      it(`${id}: no Korean is left (language names aside)`, () => {
        expect(keys.filter((k) => !k.startsWith('menu.lang.') && /[가-힣]/.test(translate(id, k)))).toEqual([]);
      });
  }
  it('Taiwan Chinese is not the mainland text with other characters', () => {
    const mainland = /视|软|默认|推流|视频|軟件|視頻|默認|屏幕|文件夾|硬件|網絡|服務器|分辨率|比特率/;
    expect(keys.filter((k) => mainland.test(translate('zh-TW', k)))).toEqual([]);
  });
});
