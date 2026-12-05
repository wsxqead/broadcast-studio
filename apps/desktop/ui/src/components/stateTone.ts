import type { SessionState } from '../protocol/types';
import type { BadgeTone } from './ui/Badge';

export function stateTone(s: SessionState): BadgeTone {
  switch (s) {
    case 'Streaming':
      return 'live';
    case 'Starting':
    case 'Connecting':
      return 'info';
    case 'Reconnecting':
    case 'Stopping':
      return 'warn';
    case 'Failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

export const canStart = (s: SessionState) => s === 'Idle' || s === 'Failed';
export const canStop = (s: SessionState) => s === 'Starting' || s === 'Connecting' || s === 'Streaming' || s === 'Reconnecting';
