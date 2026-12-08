import { describe, expect, it } from 'vitest';
import { initialState, reducer } from '../state/store';
import type { AudioData } from '../protocol/types';
import { balanceLabel, parseSyncOffset, toggleTrack } from './AudioAdvancedDialog';
import { deviceOptions } from './AudioDeviceSettings';
import { nextFilterName } from './FilterPanel';
import { formatExtension, formatSupports, previewFileName } from './RecordingSettings';

describe('advanced audio helpers (Phase 5.4)', () => {
  it('switches tracks on and off, sorted', () => {
    const ch = { tracks: [{ track: 3 }, { track: 1 }] };
    expect(toggleTrack(ch, 2, true)).toEqual([{ track: 1 }, { track: 2 }, { track: 3 }]);
    expect(toggleTrack(ch, 3, false)).toEqual([{ track: 1 }]);
    expect(toggleTrack({ tracks: [{ track: 1 }] }, 1, false)).toEqual([]);
  });
  it('labels the balance', () => {
    expect(balanceLabel(0.5)).toBe('C');
    expect(balanceLabel(0)).toBe('L100 R0');
    expect(balanceLabel(0.25)).toBe('L75 R25');
  });
  it('accepts only integer sync offsets in the libobs range', () => {
    expect(parseSyncOffset('120')).toBe(120);
    expect(parseSyncOffset('-950')).toBe(-950);
    expect(parseSyncOffset('-951')).toBeNull();
    expect(parseSyncOffset('20001')).toBeNull();
    expect(parseSyncOffset('1.5')).toBeNull();
    expect(parseSyncOffset('')).toBeNull();
  });
});

describe('device and filter choices', () => {
  const labels = { off: 'off', def: 'default', missing: (id: string) => `missing ${id}` };
  it('offers off, default, the listed devices, and a saved device that is gone', () => {
    const opts = deviceOptions('{gone}', [{ id: 'default', name: 'Default' }, { id: '{a}', name: 'Mic A' }], labels);
    expect(opts.map((o) => o.value)).toEqual(['disabled', 'default', '{a}', '{gone}']);
    expect(opts[3]).toMatchObject({ label: 'missing {gone}', missing: true });
  });
  it('does not repeat a listed device', () => {
    expect(deviceOptions('{a}', [{ id: '{a}', name: 'Mic A' }], labels).filter((o) => o.value === '{a}')).toHaveLength(1);
  });
  it('picks a free filter name', () => {
    expect(nextFilterName('Gain', [])).toBe('Gain');
    expect(nextFilterName('Gain', ['Gain', 'Gain 2'])).toBe('Gain 3');
  });
});

describe('recording helpers', () => {
  it('maps formats to the extension the host adds', () => {
    expect(formatExtension('mkv')).toBe('.mkv');
    expect(formatExtension('fragmented_mp4')).toBe('.mp4');
    expect(formatExtension('fragmented_mov')).toBe('.mov');
    expect(formatExtension(undefined)).toBe('.mp4'); // Phase 5.1 presets
  });
  it('keeps AV1 out of MOV', () => {
    expect(formatSupports('mov', 'av1')).toBe(false);
    expect(formatSupports('fragmented_mov', 'av1')).toBe(false);
    expect(formatSupports('mkv', 'av1')).toBe(true);
    expect(formatSupports('mov', 'hevc')).toBe(true);
  });
  it('previews the file name of a pattern', () => {
    const when = new Date(2026, 11, 9, 7, 5, 3);
    expect(previewFileName('rec-%Y%m%d-%H%M%S', 'mkv', when)).toBe('rec-20261209-070503.mkv');
    expect(previewFileName('show', 'mov', when)).toBe('show.mov');
  });
});

describe('store: audio devices event', () => {
  it('replaces channels and device info', () => {
    const data: AudioData = {
      channels: [
        {
          id: 'global:mic',
          name: '마이크',
          role: 'mic',
          sourceType: 'wasapi_input_capture',
          volumeDb: 0,
          volumeMul: 1,
          muted: false,
          active: true,
          monitoring: false,
          mono: false,
          balance: 0.5,
          syncOffsetMs: 0,
          tracks: [{ track: 1 }],
          filters: 0,
          device: { id: 'x', name: '', status: 'not_found' },
        },
      ],
      global: { desktop: 'disabled', mic: 'x' },
      monitoringDevice: 'default',
      devices: { inputs: [], outputs: [], monitoring: [{ id: 'default', name: 'Default' }], processCapture: true, monitoringAvailable: true },
    };
    const s = reducer(initialState, { type: 'event', event: 'audio.devicesChanged', data });
    expect(s.audio).toHaveLength(1);
    expect(s.audioInfo?.global.mic).toBe('x');
    expect(s.audioInfo?.devices.processCapture).toBe(true);
  });
});
