import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { formatKbps } from '../app/format';
import { useLang, useT } from '../i18n';
import type { PreflightResult } from '../protocol/types';
import { FindingList } from './FindingList';
import { PlatformMark } from './PlatformMark';
import { usePlatforms } from './PlatformFields';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

/**
 * Pre-broadcast check (Phase 13, D-97). Everything from the host is an
 * estimate derived from saved settings; measured values (bitrate of running
 * channels) come from the live engine statistics and are shown separately.
 * Nothing here connects to a server or measures the network.
 */
export function PreflightDialog({ onClose }: { onClose: () => void }) {
  const { bridge, state, openConfig } = useApp();
  const t = useT();
  const lang = useLang();
  const platforms = usePlatforms();
  const [res, setRes] = useState<PreflightResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setRes(await bridge.request<PreflightResult>('preflight.run'));
    } catch (e) {
      setError(describeError(lang, e));
    } finally {
      setBusy(false);
    }
  }, [bridge, lang]);
  useEffect(() => {
    let alive = true;
    bridge
      .request<PreflightResult>('preflight.run')
      .then((r) => alive && setRes(r))
      .catch((e) => alive && setError(describeError(lang, e)));
    return () => {
      alive = false;
    };
  }, [bridge, lang]);

  const measured = Object.values(state.outputs).filter((o) => o.kind === 'rtmp' && o.state === 'Streaming');
  const measuredKbps = measured.reduce((a, o) => a + o.kbps, 0);
  const s = res?.summary;
  const verdict = !s ? null : s.errors > 0 ? 'error' : s.warnings > 0 ? 'warn' : 'ok';
  return (
    <Dialog
      title={t('p13.pre.title')}
      className="ui-dialog--wide preflight"
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button onClick={() => void run()} disabled={busy} data-testid="preflight-rerun">
            {t('p13.pre.rerun')}
          </Button>
          <Button variant="primary" onClick={onClose} data-testid="preflight-close">
            {t('common.close')}
          </Button>
        </>
      }
    >
      <div data-testid="preflight" data-verdict={verdict ?? ''}>
        {s && (
          <>
            <div className="cfg-row" data-testid="preflight-summary">
              <Badge tone={verdict === 'error' ? 'danger' : verdict === 'warn' ? 'warn' : 'ok'}>{t(`p13.pre.verdict.${verdict}` as 'p13.pre.verdict.ok')}</Badge>
              <span className="small">{t('p13.pre.counts', { n: s.enabled, e: s.errors, w: s.warnings })}</span>
            </div>
            <dl className="rail-detail__stats small preflight__stats">
              <div>
                <dt>{t('p13.pre.estimate')}</dt>
                <dd className="mono" data-testid="preflight-estimate">
                  {formatKbps(s.estimatedKbps)}
                </dd>
              </div>
              <div>
                <dt>{t('p13.pre.measured')}</dt>
                <dd className="mono" data-testid="preflight-measured">
                  {measured.length > 0 ? formatKbps(measuredKbps) : '-'}
                </dd>
              </div>
              <div>
                <dt>{t('p13.pre.encoders')}</dt>
                <dd className="mono">{t('p13.pre.encodersValue', { n: s.videoEncoders, g: s.sharedEncoderGroups })}</dd>
              </div>
              <div className="rail-detail__wide">
                <dt>{t('p13.pre.hw')}</dt>
                <dd>{[s.usesGpuEncoder && t('p13.pre.gpu'), s.usesCpuEncoder && t('p13.pre.cpu')].filter(Boolean).join(' · ') || '-'}</dd>
              </div>
            </dl>
            <p className="small muted">{t('p13.pre.estimateNote')}</p>
            <FindingList findings={res.general} testId="preflight-general" />
            <ul className="preflight__targets">
              {res.targets.map((tg) => (
                <li key={tg.id} data-testid="preflight-target" data-id={tg.id} data-enabled={tg.enabled}>
                  <div className="cfg-row">
                    <PlatformMark adapter={tg.adapter} size="sm" />
                    <strong>{tg.name}</strong>
                    <span className="small muted">{platforms.find((p) => p.id === tg.adapter)?.name ?? tg.adapter}</span>
                    {!tg.enabled && <Badge>{t('outputs.excluded')}</Badge>}
                    {!tg.hasKey && <Badge tone="warn">{t('outputs.noKey')}</Badge>}
                    <span className="grow" />
                    <span className="small mono">
                      {tg.width}×{tg.height} @ {tg.fps} · {formatKbps(tg.videoKbps + tg.audioKbps)} · {tg.ownEncoder ? t('outputs.own') : t('outputs.shared')}
                    </span>
                    <Button small onClick={() => (onClose(), openConfig('streamPreset', tg.id))}>
                      {t('outputs.edit')}
                    </Button>
                  </div>
                  {tg.enabled && <FindingList findings={tg.findings.filter((f) => f.level !== 'info')} testId="preflight-target-findings" />}
                </li>
              ))}
            </ul>
          </>
        )}
        {!s && !error && <p className="muted">{t('p13.pre.running')}</p>}
        <p className="small muted">{t('p13.pre.noNetwork')}</p>
      </div>
    </Dialog>
  );
}
