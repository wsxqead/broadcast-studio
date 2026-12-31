import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import type { EncoderTestResult } from '../protocol/types';
import { formatFps } from '../app/videoFormat';
import { pickEncoder } from '../app/encoderPick';
import { Button } from './ui/Button';

/** Setup wizard: a short local trial of the available H.264 encoders (nothing saved or sent, nothing applied). */
export function EncoderTrial({
  width,
  height,
  bitrateKbps,
  live,
  chosen,
  onPick,
  onLower,
}: {
  width: number;
  height: number;
  bitrateKbps: number;
  live: boolean;
  /** Encoder kind the wizard will use now. */
  chosen?: string;
  onPick?: (kind: string) => void;
  /** Set when a smaller setting exists to fall back to after a failed trial. */
  onLower?: () => void;
}) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const encoders = state.capabilities?.videoEncoders ?? [];
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EncoderTestResult | null>(null);
  const [error, setError] = useState('');
  useEffect(
    () =>
      bridge.on('encoderTest.result', (r) => {
        setBusy(false);
        setResult(r);
      }),
    [bridge],
  );
  const start = () => {
    setBusy(true);
    setResult(null);
    setError('');
    void bridge.request('encoderTest.start', { encoders: encoders.map((e) => ({ id: e.id })), width, height, bitrateKbps }).catch((e: unknown) => {
      setBusy(false);
      setError(describeError(lang, e));
    });
  };
  const name = (id: string) => encoders.find((e) => e.id === id)?.name ?? id;
  const best = result && !result.aborted ? pickEncoder(result.results, encoders) : null;
  const bestKind = encoders.find((e) => e.id === best)?.kind;
  return (
    <div data-testid="wiz-trial">
      <Button small disabled={busy || live || encoders.length === 0} onClick={start} data-testid="wiz-trial-run">
        {t(busy ? 'b4.wiz.testing' : 'b4.wiz.test')}
      </Button>
      <p className="small muted">{t('b4.wiz.testHint')}</p>
      {error && <p className="small output__error">{error}</p>}
      {result?.aborted && <p className="small output__error">{t('b4.wiz.aborted')}</p>}
      {result && !result.aborted && (
        <>
          <ul className="wiz__list" data-testid="wiz-trial-rows">
            {result.results.map((r) => (
              <li key={r.id} className="small">
                {r.ok
                  ? t('b4.wiz.row', { name: name(r.id), frames: r.frames, skipped: r.skippedFrames, cpu: r.cpuPercent.toFixed(1) })
                  : t('b4.wiz.rowFail', { name: name(r.id), error: r.error })}
              </li>
            ))}
          </ul>
          <p data-testid="wiz-trial-pick">
            {best ? t('b4.wiz.pick', { name: name(best), w: result.width, h: result.height, fps: formatFps(result.fps) }) : t('b4.wiz.none')}
          </p>
          {bestKind && onPick && bestKind !== chosen && (
            <Button small onClick={() => onPick(bestKind)} data-testid="wiz-trial-use">
              {t('b4.wiz.use')}
            </Button>
          )}
          {bestKind && bestKind === chosen && <p className="small muted">{t('b4.wiz.used')}</p>}
          {!best && onLower && (
            <Button small onClick={onLower} data-testid="wiz-trial-lower">
              {t('b4.wiz.lower')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
