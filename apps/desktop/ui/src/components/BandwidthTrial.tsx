import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { pickServer, toMeasure, type ServerTrial } from '../app/serverPick';
import { useLang, useT } from '../i18n';
import type { BandwidthTestResult, ConfigSnapshot, IngestServer, StreamPresetDoc } from '../protocol/types';
import { Button } from './ui/Button';

/** Channels whose server takes a measurement without (Twitch) or with the user's knowledge (their own server). */
export function measurableChannels(cfg: ConfigSnapshot | null | undefined): StreamPresetDoc[] {
  const stored = new Set((cfg?.secrets ?? []).map((s) => s.id)); // channels with a stored key
  return ((cfg?.items.streamPreset ?? []) as StreamPresetDoc[]).filter(
    (p) => (p.service.adapter === 'twitch' || p.service.adapter === 'custom-rtmp') && /^rtmps?:\/\//i.test(p.service.settings.server) && stored.has(p.id),
  );
}

/** Setup wizard: upload measurement against one of the user's channels. Runs only when asked; no result is made up. */
export function BandwidthTrial({ bitrateKbps, live, onUse }: { bitrateKbps: number; live: boolean; onUse: (kbps: number) => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const channels = measurableChannels(state.config);
  const [picked, setPicked] = useState('');
  const channel = channels.find((c) => c.id === picked) ?? channels[0];
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BandwidthTestResult | null>(null);
  const [error, setError] = useState('');
  // Automatic server choice (Twitch): what is left to measure and what was measured.
  const auto = useRef<{ id: string; kbps: number; queue: IngestServer[]; current?: IngestServer; done: ServerTrial[] } | null>(null);
  const [progress, setProgress] = useState('');
  const [choice, setChoice] = useState<{ id: string; trial: ServerTrial | null } | null>(null);
  useEffect(() => {
    const end = () => {
      auto.current = null;
      setProgress('');
      setBusy(false);
    };
    const next = () => {
      const run = auto.current;
      if (!run) return;
      run.current = run.queue.shift();
      if (!run.current) {
        setChoice({ id: run.id, trial: pickServer(run.done) });
        return end();
      }
      setProgress(run.current.name);
      void bridge.request('bandwidthTest.start', { streamPresetId: run.id, bitrateKbps: run.kbps, server: run.current.url }).catch((e: unknown) => {
        end();
        setError(describeError(lang, e));
      });
    };
    const offServers = bridge.on('bandwidthTest.servers', ({ servers }) => {
      if (!auto.current) return;
      auto.current.queue = toMeasure(servers);
      next();
    });
    const offResult = bridge.on('bandwidthTest.result', (r) => {
      const run = auto.current;
      if (!run || r.error === 'aborted') {
        end();
        setResult(r);
        return;
      }
      if (run.current) run.done.push({ server: run.current, result: r });
      next();
    });
    return () => {
      offServers();
      offResult();
    };
  }, [bridge, lang]);
  // Leaving the step ends a running measurement: nothing keeps sending out of sight.
  useEffect(() => () => void bridge.request('bandwidthTest.cancel').catch(() => undefined), [bridge]);

  const start = () => {
    if (!channel) return;
    setBusy(true);
    setResult(null);
    setChoice(null);
    setError('');
    void bridge.request('bandwidthTest.start', { streamPresetId: channel.id, bitrateKbps }).catch((e: unknown) => {
      setBusy(false);
      setError(describeError(lang, e));
    });
  };
  const chooseServer = () => {
    if (!channel) return;
    auto.current = { id: channel.id, kbps: bitrateKbps, queue: [], done: [] };
    setBusy(true);
    setResult(null);
    setChoice(null);
    setError('');
    void bridge.request('bandwidthTest.servers', { streamPresetId: channel.id }).catch((e: unknown) => {
      auto.current = null;
      setBusy(false);
      setError(describeError(lang, e));
    });
  };
  const applyServer = async (url: string) => {
    if (!channel) return;
    try {
      await bridge.request('config.update', { kind: 'streamPreset', id: channel.id, data: { service: { ...channel.service, settings: { ...channel.service.settings, server: url } } } });
      setChoice(null);
    } catch (e) {
      setError(describeError(lang, e));
    }
  };
  const listed = channel?.service.adapter === 'twitch' && channel.service.settings.server.startsWith('rtmp://');
  const chosen = choice && choice.id === channel?.id ? choice : null;
  const cancel = () => {
    auto.current = null;
    setProgress('');
    setBusy(false);
    void bridge.request('bandwidthTest.cancel').catch(() => undefined);
  };
  const failed = result && !result.ok ? (result.error === 'lost' || result.error === 'aborted' ? result.error : 'connect') : null;

  return (
    <div data-testid="wiz-bandwidth">
      <h4>{t('bw.title')}</h4>
      {!channel ? (
        <p className="small muted" data-testid="wiz-bandwidth-none">
          {t('bw.none')}
        </p>
      ) : (
        <>
          <p className="small muted">{t('bw.hint')}</p>
          <div className="cfg-row">
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('bw.channel')}</span>
              <select value={channel.id} disabled={busy} onChange={(e) => (setPicked(e.target.value), setResult(null), setChoice(null))} data-testid="wiz-bandwidth-channel">
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <Button small disabled={busy || live} onClick={start} data-testid="wiz-bandwidth-run">
              {t(busy ? 'bw.running' : 'bw.run')}
            </Button>
            {listed && (
              <Button small disabled={busy || live} onClick={chooseServer} data-testid="wiz-server-auto">
                {t('bw.auto')}
              </Button>
            )}
            {busy && (
              <Button small onClick={cancel} data-testid="wiz-bandwidth-cancel">
                {t('bw.cancel')}
              </Button>
            )}
          </div>
          <p className="small muted">{t(channel.service.adapter === 'twitch' ? 'bw.twitchNote' : 'bw.ownNote')}</p>
        </>
      )}
      {channel && !listed && <p className="small muted" data-testid="wiz-server-manual">{t('bw.manual')}</p>}
      {progress && (
        <p className="small muted" role="status">
          {t('bw.trying', { server: progress })}
        </p>
      )}
      {chosen && (
        <div data-testid="wiz-server-result">
          {chosen.trial ? (
            <>
              <p className="small">
                {t('bw.chosen', { server: chosen.trial.server.name, ms: chosen.trial.server.ms, measured: chosen.trial.result.measuredKbps ?? 0 })}
              </p>
              {chosen.trial.server.url === channel?.service.settings.server ? (
                <p className="small muted">{t('bw.serverInUse')}</p>
              ) : (
                <Button small onClick={() => void applyServer(chosen.trial!.server.url)} data-testid="wiz-server-use">
                  {t('bw.useServer')}
                </Button>
              )}
            </>
          ) : (
            <p className="small output__error" role="alert">
              {t('bw.noServer')}
            </p>
          )}
        </div>
      )}
      {error && <p className="small output__error">{error}</p>}
      {failed && (
        <p className="small output__error" role="alert" data-testid="wiz-bandwidth-result">
          {t(`bw.err.${failed}`)}
        </p>
      )}
      {result?.ok && (
        <div data-testid="wiz-bandwidth-result">
          <p className={result.verdict === 'limited' ? 'small output__error' : 'small'}>
            {t(`bw.${result.verdict ?? 'unclear'}`, { target: result.targetKbps, measured: result.measuredKbps ?? 0, dropped: result.droppedFrames ?? 0 })}
          </p>
          {result.verdict === 'limited' &&
            ((result.suggestedKbps ?? 0) >= 500 ? (
              <Button small onClick={() => onUse(result.suggestedKbps!)} data-testid="wiz-bandwidth-use">
                {t('bw.use', { kbps: result.suggestedKbps! })}
              </Button>
            ) : (
              <p className="small muted">{t('bw.tooLow')}</p>
            ))}
        </div>
      )}
    </div>
  );
}
