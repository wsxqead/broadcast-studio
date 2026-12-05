import { describe, expect, it } from 'vitest';
import { BridgeError } from '../protocol/bridge';
import { describeError } from './errors';

describe('describeError', () => {
  it('translates host reasons with their detail', () => {
    expect(describeError('ko', new BridgeError('rejected', 'output_on_air|Local A'))).toContain('"Local A" 송출 중');
    expect(describeError('en', new BridgeError('rejected', 'on_air|'))).toContain('Stop every output');
  });
  it('keeps unknown messages as code: message', () => {
    expect(describeError('en', new BridgeError('internal', 'boom'))).toBe('internal: boom');
  });
});
