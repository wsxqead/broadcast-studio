import { useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { LIMITS, PRESETS, RATIOS, describeSize, keepAspect, orientation, presetsFor, ratioOf, sizeProblem, swap, type RatioId } from '../app/resolution';
import { useT, type MessageKey } from '../i18n';
import type { PresetFinding, ProfileDoc, VideoCheckResult } from '../protocol/types';
import { COLOR_FORMATS, COLOR_SPACES, COMMON_FPS, DEEP_FORMATS, HDR_SPACES, effectiveFps } from '../app/videoFormat';
import { FindingList } from './FindingList';
import { Button } from './ui/Button';

type Video = ProfileDoc['video'];

/** Nearest preset of a ratio to a pixel count (keeps the "size class" when the ratio changes). */
function nearestPreset(ratio: RatioId, w: number, h: number) {
  const px = w * h;
  return [...presetsFor(ratio)].sort((a, b) => Math.abs(a.width * a.height - px) - Math.abs(b.width * b.height - px))[0];
}

/**
 * Width/height editor (Phase 13, D-95): ratio chips, presets (SD..4K), numeric
 * fields, swap and "keep ratio". Used for the canvas, the output size and the
 * per-destination size. The host validates the result again (video_rules.cpp).
 */
export function ResolutionFields({
  w,
  h,
  canvas,
  lock,
  onLock,
  onChange,
  disabled,
  id,
  profile = canvas,
}: {
  w: number;
  h: number;
  canvas: boolean;
  lock: boolean;
  onLock: (on: boolean) => void;
  onChange: (w: number, h: number) => void;
  disabled?: boolean;
  id: string;
  /** Canvas or profile output: up to 8K. */
  profile?: boolean;
}) {
  const t = useT();
  const max = profile ? LIMITS.profileMax : LIMITS.max;
  const fits = (p: { width: number; height: number }) => p.width <= max && p.height <= max;
  const ratio = ratioOf(w, h);
  const preset = PRESETS.find((p) => p.width === w && p.height === h);
  const problem = sizeProblem(w, h, canvas, profile);
  const orient = orientation(w, h);
  return (
    <div className="res" data-testid={`res-${id}`} data-orientation={orient}>
      <div className="res__ratios" role="group" aria-label={t('p13.video.ratio')}>
        {RATIOS.map((r) => (
          <Button
            key={r}
            small
            variant={ratio === r ? 'primary' : undefined}
            disabled={disabled}
            aria-pressed={ratio === r}
            data-testid={`res-${id}-ratio-${r}`}
            onClick={() => {
              const p = nearestPreset(r, w, h);
              onChange(p.width, p.height);
            }}
          >
            {r}
          </Button>
        ))}
      </div>
      <div className="cfg-row">
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('p13.video.preset')}</span>
          <select
            value={preset?.id ?? 'custom'}
            disabled={disabled}
            data-testid={`res-${id}-preset`}
            onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value);
              if (p) onChange(p.width, p.height);
            }}
          >
            {!preset && <option value="custom">{t('p13.video.custom')}</option>}
            {RATIOS.map((r) => (
              <optgroup key={r} label={r}>
                {presetsFor(r).filter(fits).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} · {p.width}×{p.height}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('p13.video.width')}</span>
          <input
            type="number"
            value={w}
            min={canvas ? LIMITS.canvasMin : LIMITS.outputMin}
            max={max}
            step={2}
            disabled={disabled}
            data-testid={`res-${id}-w`}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (lock) onChange(...keepAspect('width', v, w, h));
              else onChange(v, h);
            }}
          />
        </label>
        <Button
          small
          icon="refresh"
          disabled={disabled}
          title={t('p13.video.swap')}
          data-testid={`res-${id}-swap`}
          onClick={() => onChange(...swap(w, h))}
        >
          {t('p13.video.swap')}
        </Button>
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('p13.video.height')}</span>
          <input
            type="number"
            value={h}
            min={canvas ? LIMITS.canvasMin : LIMITS.outputMin}
            max={max}
            step={2}
            disabled={disabled}
            data-testid={`res-${id}-h`}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (lock) onChange(...keepAspect('height', v, w, h));
              else onChange(w, v);
            }}
          />
        </label>
      </div>
      <div className="cfg-row small muted">
        <label>
          <input type="checkbox" checked={lock} disabled={disabled} onChange={(e) => onLock(e.target.checked)} data-testid={`res-${id}-lock`} /> {t('p13.video.lock')}
        </label>
        <span data-testid={`res-${id}-desc`}>
          {describeSize(w, h)} · {t(`p13.video.orient.${orient}` as MessageKey)}
        </span>
      </div>
      {problem && (
        <p className="small res__problem" role="alert" data-testid={`res-${id}-problem`}>
          {t(`finding.size_${problem === 'odd' ? 'odd' : problem === 'pixels' ? 'pixels' : 'range'}` as MessageKey, { a: id, b: `${w}x${h}` })}
        </p>
      )}
    </div>
  );
}

type ScaleFilter = NonNullable<Video['scaleFilter']>;

/** FPS: the common rates, any whole number, or a fraction (ADV-02). */
export function FpsField({ fps, den, onChange, disabled, testId }: { fps: number; den: number; onChange: (fps: number, den: number) => void; disabled?: boolean; testId: string }) {
  const t = useT();
  const key = `${fps}/${den}`;
  const [custom, setCustom] = useState(false);
  const listed = COMMON_FPS.some((f) => `${f.fps}/${f.den}` === key);
  return (
    <div className="cfg-row">
      <label className="cfg-field">
        <span className="cfg-field__label small muted">{t('cfg.fps')}</span>
        <select
          value={custom || !listed ? 'custom' : key}
          disabled={disabled}
          data-testid={testId}
          onChange={(e) => {
            setCustom(e.target.value === 'custom');
            const f = COMMON_FPS.find((x) => `${x.fps}/${x.den}` === e.target.value);
            if (f) onChange(f.fps, f.den);
          }}
        >
          {COMMON_FPS.map((f) => (
            <option key={`${f.fps}/${f.den}`} value={`${f.fps}/${f.den}`}>
              {f.label}
            </option>
          ))}
          <option value="custom">{t('cfg.fpsCustom')}</option>
        </select>
      </label>
      {(custom || !listed) && (
        <>
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('cfg.fpsNum')}</span>
            <input type="number" min={1} max={240000} value={fps} disabled={disabled} data-testid={`${testId}-num`} onChange={(e) => onChange(Number(e.target.value), den)} />
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('cfg.fpsDen')}</span>
            <input type="number" min={1} max={1001} value={den} disabled={disabled} data-testid={`${testId}-den`} onChange={(e) => onChange(fps, Number(e.target.value))} />
          </label>
        </>
      )}
    </div>
  );
}

/** Color format, space and range, and the HDR levels (ADV-03). An HDR space needs a 10-bit format. */
function ColorFields({ video, set, locked }: { video: Video; set: (v: Video) => void; locked: boolean }) {
  const t = useT();
  const format = video.colorFormat ?? 'NV12';
  const space = video.colorSpace ?? '709';
  const isHdr = HDR_SPACES.includes(space);
  const deep = DEEP_FORMATS.includes(format);
  const select = (label: MessageKey, value: string, options: readonly string[], testId: string, apply: (v: string) => void, text: (v: string) => string = (v) => v) => (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{t(label)}</span>
      <select value={value} disabled={locked} data-testid={testId} onChange={(e) => apply(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {text(o)}
          </option>
        ))}
      </select>
    </label>
  );
  const level = (label: MessageKey, value: number, min: number, max: number, apply: (v: number) => void) => (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{t(label)}</span>
      <input type="number" min={min} max={max} value={value} disabled={locked} onChange={(e) => apply(Number(e.target.value))} />
    </label>
  );
  return (
    <details className="video-color" open={format !== 'NV12' || space !== '709' || video.colorRange === 'full'}>
      <summary data-testid="video-color">{t('cfg.color')}</summary>
      <div className="cfg-row">
        {select('cfg.colorFormat', format, COLOR_FORMATS, 'video-color-format', (v) =>
          set({ ...video, colorFormat: v, colorSpace: isHdr && !DEEP_FORMATS.includes(v) ? '709' : space }),
        )}
        {select('cfg.colorSpace', space, COLOR_SPACES, 'video-color-space', (v) =>
          set({ ...video, colorSpace: v, colorFormat: HDR_SPACES.includes(v) && !deep ? 'P010' : format }),
        )}
        {select('cfg.colorRange', format === 'BGRA' ? 'full' : (video.colorRange ?? 'partial'), ['partial', 'full'], 'video-color-range', (v) => set({ ...video, colorRange: v as 'partial' | 'full' }), (v) =>
          t(`cfg.range_${v}` as MessageKey),
        )}
      </div>
      {(isHdr || deep) && (
        <div className="cfg-row">
          {level('cfg.sdrWhite', video.sdrWhite ?? 300, 80, 480, (sdrWhite) => set({ ...video, sdrWhite }))}
          {level('cfg.hdrPeak', video.hdrPeak ?? 1000, 100, 10000, (hdrPeak) => set({ ...video, hdrPeak }))}
        </div>
      )}
      {(isHdr || deep) && <p className="small muted">{t('cfg.colorDeepNote')}</p>}
    </details>
  );
}

/** Host findings (video.check) for a canvas/output draft, re-checked shortly after every edit. */
export function useVideoCheck(v: Video, encoder: string): VideoCheckResult | null {
  const { bridge } = useApp();
  const [res, setRes] = useState<VideoCheckResult | null>(null);
  const key = JSON.stringify([v.baseWidth, v.baseHeight, v.outputWidth ?? 0, v.outputHeight ?? 0, effectiveFps(v.fps, v.fpsDen), encoder]);
  useEffect(() => {
    let alive = true;
    const h = setTimeout(() => {
      const [bw, bh, ow, oh, fps, enc] = JSON.parse(key) as [number, number, number, number, number, string];
      bridge
        .request<VideoCheckResult>('video.check', { baseWidth: bw, baseHeight: bh, outputWidth: ow, outputHeight: oh, fps, encoder: enc })
        .then((r) => alive && setRes(r))
        .catch(() => alive && setRes(null));
    }, 200);
    return () => {
      alive = false;
      clearTimeout(h);
    };
  }, [bridge, key]);
  return res;
}

/**
 * Profile video block: canvas size, optional separate output size, fps. While
 * a broadcast or recording runs the host refuses to rebuild the canvas, so the
 * fields are locked and say why.
 */
export function ProfileVideoFields({ video, set, locked, encoder = 'nvenc', children }: { video: Video; set: (v: Video) => void; locked: boolean; encoder?: string; children?: ReactNode }) {
  const t = useT();
  const lock = video.aspectLock ?? true;
  // 0 / absent = same as the canvas (the host removes the fields when it receives 0).
  const sameOut = !video.outputWidth || !video.outputHeight;
  const ow = video.outputWidth ?? video.baseWidth;
  const oh = video.outputHeight ?? video.baseHeight;
  const check = useVideoCheck(video, encoder);
  const findings: PresetFinding[] = check?.findings ?? [];
  return (
    <div className="video-fields" data-testid="video-fields">
      {locked && (
        <p className="small res__locked" data-testid="video-locked">
          {t('p13.video.liveLocked')}
        </p>
      )}
      <h5>{t('p13.video.canvas')}</h5>
      <ResolutionFields
        id="canvas"
        canvas
        w={video.baseWidth}
        h={video.baseHeight}
        lock={lock}
        disabled={locked}
        onLock={(aspectLock) => set({ ...video, aspectLock })}
        onChange={(baseWidth, baseHeight) => {
          // With "same as canvas" the output follows; otherwise it keeps its own size.
          set({ ...video, baseWidth, baseHeight });
        }}
      />
      <h5>{t('p13.video.output')}</h5>
      <label className="small">
        <input
          type="checkbox"
          checked={sameOut}
          disabled={locked}
          data-testid="video-same-output"
          onChange={(e) =>
            set(e.target.checked ? { ...video, outputWidth: 0, outputHeight: 0 } : { ...video, outputWidth: video.baseWidth, outputHeight: video.baseHeight })
          }
        />{' '}
        {t('p13.video.sameAsCanvas')}
      </label>
      {!sameOut && (
        <ResolutionFields
          id="output"
          canvas={false}
          profile
          w={ow}
          h={oh}
          lock={lock}
          disabled={locked}
          onLock={(aspectLock) => set({ ...video, aspectLock })}
          onChange={(outputWidth, outputHeight) => set({ ...video, outputWidth, outputHeight })}
        />
      )}
      <FpsField fps={video.fps} den={video.fpsDen ?? 1} disabled={locked} testId="video-fps" onChange={(fps, fpsDen) => set({ ...video, fps, fpsDen })} />
      {!sameOut && (
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('cfg.scaleFilter')}</span>
          <select value={video.scaleFilter ?? 'bicubic'} disabled={locked} data-testid="video-scale" onChange={(e) => set({ ...video, scaleFilter: e.target.value as ScaleFilter })}>
            {(['bilinear', 'area', 'bicubic', 'lanczos'] as const).map((f) => (
              <option key={f} value={f}>
                {t(`cfg.scale_${f}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
      )}
      <ColorFields video={video} set={set} locked={locked} />
      <FindingList findings={findings} testId="video-findings" />
      <p className="small muted">{t('p13.video.applyNote')}</p>
      {children}
    </div>
  );
}
