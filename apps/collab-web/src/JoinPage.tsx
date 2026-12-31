import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ConnectionQuality, type Track } from 'livekit-client';
import { api, ApiError, type Mine, type Relay, type Seat } from './api';
import { names, pick, tables, type Key, type Lang } from './i18n';
import { useCall, type Devices, type Person } from './useCall';

const SEAT = 'onframe-collab-seat';
/** Refusals of the server that have a text of their own; anything else is shown as it is. */
const REASONS = ['bad_invite', 'lobby_full', 'too_many_requests', 'name_required', 'rejected', 'kicked', 'closed', 'gone'];
const QUALITY: Record<ConnectionQuality, Key> = {
  [ConnectionQuality.Excellent]: 'quality.excellent',
  [ConnectionQuality.Good]: 'quality.good',
  [ConnectionQuality.Poor]: 'quality.poor',
  [ConnectionQuality.Lost]: 'quality.lost',
  [ConnectionQuality.Unknown]: 'quality.unknown',
};
const LANG = 'onframe-collab-lang';
const LangContext = createContext<Lang>('en');
const useT = () => {
  const lang = useContext(LangContext);
  return (key: Key) => tables[lang][key];
};
const firstLanguage = (): Lang => {
  const chosen = localStorage.getItem(LANG);
  return chosen && chosen in tables ? (chosen as Lang) : pick(navigator.languages);
};

const saved = (): (Seat & { external: boolean }) | null => {
  try {
    return JSON.parse(sessionStorage.getItem(SEAT) ?? 'null');
  } catch {
    return null;
  }
};

function Media({ track, muted }: { track: Track; muted: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current!;
    track.attach(element);
    element.muted = muted;
    return () => {
      track.detach(element);
    };
  }, [track, muted]);
  return <video ref={ref} autoPlay playsInline />;
}

function Tile({ person }: { person: Person }) {
  const t = useT();
  const picture = person.screen ?? person.camera;
  return (
    <figure className={person.speaking ? 'tile speaking' : 'tile'} data-identity={person.identity}>
      {picture ? <Media track={picture} muted /> : <div className="nopicture">{person.name.slice(0, 2)}</div>}
      {person.audio.map((t) => (
        <Media key={t.sid} track={t} muted={false} />
      ))}
      <figcaption>
        {person.name}
        {person.self && ` ${t('me')}`}
        {!person.micOn && ` · ${t('muted')}`}
        <span className={`quality q-${person.quality}`}>{t(QUALITY[person.quality])}</span>
      </figcaption>
    </figure>
  );
}

function Addresses({ relay }: { relay: Relay }) {
  const t = useT();
  const rows = [
    ['SRT', relay.srt],
    ['RTMP', relay.rtmp],
    [t('whipUrl'), relay.whip],
    [t('whipToken'), relay.whipToken],
  ].filter(([, value]) => value) as [string, string][];
  return (
    <section className="addresses">
      <h2>{t('send.title')}</h2>
      <p>{t('send.one')}</p>
      <p>{t('send.audio')}</p>
      <p>{t('send.keyframe')}</p>
      {rows.map(([name, value]) => (
        <label key={name}>
          {name}
          <span className="row">
            <input readOnly value={value} onFocus={(e) => e.target.select()} />
            <button onClick={() => void navigator.clipboard.writeText(value)}>{t('copy')}</button>
          </span>
        </label>
      ))}
    </section>
  );
}

function Call(props: { mine: Mine; devices: Devices; external: boolean; onLeave: () => void }) {
  const { mine, devices, external, onLeave } = props;
  const t = useT();
  const [first] = useState({ url: mine.url!, token: mine.token! }); // a later token of the same seat must not reconnect
  const call = useCall({ ...first, seats: mine.seats ?? 4, talkOnly: external, devices });
  const canShare = !!navigator.mediaDevices?.getDisplayMedia;
  return (
    <main className="call" onClick={call.startAudio}>
      <header>
        <h1>{mine.roomName}</h1>
        <span data-testid="state">{t(call.state === 'connected' ? 'state.connected' : call.state === 'reconnecting' ? 'state.reconnecting' : call.state === 'connecting' ? 'state.connecting' : 'state.disconnected')}</span>
      </header>
      {call.error && <p className="error">{call.error}</p>}
      <div className="tiles">
        {call.people.map((p) => (
          <Tile key={p.identity} person={p} />
        ))}
      </div>
      {external && mine.relay && <Addresses relay={mine.relay} />}
      {external && mine.relayOff && <p className="error">{t('relayOff')}</p>}
      <nav>
        <button aria-pressed={call.media.mic} onClick={() => void call.toggle('mic')}>
          {t(call.media.mic ? 'mic.off' : 'mic.on')}
        </button>
        {!external && (
          <button aria-pressed={call.media.camera} onClick={() => void call.toggle('camera')}>
            {t(call.media.camera ? 'camera.off' : 'camera.on')}
          </button>
        )}
        {!external && canShare && (
          <button aria-pressed={call.media.screen} onClick={() => void call.toggle('screen')}>
            {t(call.media.screen ? 'screen.off' : 'screen.on')}
          </button>
        )}
        <button className="leave" onClick={onLeave}>
          {t('leave')}
        </button>
      </nav>
    </main>
  );
}

export function JoinPage() {
  const [lang, setLang] = useState<Lang>(firstLanguage);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = tables[lang].title;
  }, [lang]);
  return (
    <LangContext.Provider value={lang}>
      <Room
        lang={lang}
        onLang={(next) => {
          localStorage.setItem(LANG, next);
          setLang(next);
        }}
      />
    </LangContext.Provider>
  );
}

function Room({ lang, onLang }: { lang: Lang; onLang: (next: Lang) => void }) {
  const t = useT();
  const code = location.hash.slice(1);
  const [seat, setSeat] = useState(saved);
  const [mine, setMine] = useState<Mine | null>(null);
  const [name, setName] = useState('');
  const [external, setExternal] = useState(false);
  const [devices, setDevices] = useState<Devices>({ camera: '', microphone: '' });
  const [list, setList] = useState<MediaDeviceInfo[]>([]);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<MediaStream | null>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  const secure = !!navigator.mediaDevices;

  const end = useCallback((why: string) => {
    sessionStorage.removeItem(SEAT);
    setSeat(null);
    setMine(null);
    setError(why);
  }, []);

  // Device names appear only after permission, so the preview is what asks for it.
  useEffect(() => {
    if (seat || !secure) return;
    let stream: MediaStream | null = null;
    let gone = false;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: devices.microphone ? { deviceId: devices.microphone } : true,
          video: external ? false : devices.camera ? { deviceId: devices.camera } : { facingMode: 'user' },
        });
      } catch {
        setError('noDevices');
      }
      if (gone) stream?.getTracks().forEach((t) => t.stop());
      else {
        setPreview(stream);
        setList(await navigator.mediaDevices.enumerateDevices());
      }
    })();
    return () => {
      gone = true;
      stream?.getTracks().forEach((t) => t.stop());
      setPreview(null);
    };
  }, [seat, secure, external, devices.camera, devices.microphone]);
  useEffect(() => {
    if (previewRef.current) previewRef.current.srcObject = preview;
  }, [preview]);

  // While a seat is held: watch for approval, removal and the end of the room.
  useEffect(() => {
    if (!seat) return;
    let timer = 0;
    let gone = false;
    const poll = async () => {
      try {
        let next = await api<Mine>('GET', `/api/me/${seat.roomId}/${seat.participantId}`, undefined, seat.ticket);
        if (next.status === 'approved' && seat.external && !next.relay) {
          next = await api<Mine>('POST', `/api/me/${seat.roomId}/${seat.participantId}/relay`, undefined, seat.ticket).catch(() => next);
        }
        if (gone) return;
        if (next.status === 'waiting' || next.status === 'approved') setMine(next);
        else return end(next.status);
      } catch (e) {
        if (e instanceof ApiError) return end(e.message);
        // the server is out of reach for a moment: keep the seat and try again
      }
      if (!gone) timer = window.setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [seat, end]);

  const join = async () => {
    setError('');
    try {
      const next = await api<Seat>('POST', '/api/join', { code, name, kind: external ? 'external' : 'browser' });
      const value = { ...next, external };
      sessionStorage.setItem(SEAT, JSON.stringify(value));
      setSeat(value);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      setError(why);
    }
  };
  const leave = () => {
    if (seat) void api('DELETE', `/api/me/${seat.roomId}/${seat.participantId}`, undefined, seat.ticket).catch(() => undefined);
    end('gone');
  };

  if (seat && mine?.status === 'approved' && mine.token) return <Call mine={mine} devices={devices} external={seat.external} onLeave={leave} />;
  if (seat) {
    return (
      <main className="card">
        <h1>{seat.roomName}</h1>
        <p data-testid="waiting">{t('waiting')}</p>
        <button onClick={leave}>{t('cancel')}</button>
      </main>
    );
  }
  const options = (kind: MediaDeviceKind) => list.filter((d) => d.kind === kind && d.deviceId);
  return (
    <main className="card">
      <h1>{t('title')}</h1>
      {!secure && <p className="error">{t('insecure')}</p>}
      {error && (
        <p className="error" data-testid="error">
          {REASONS.includes(error) || error === 'noDevices' ? t(error as Key) : error}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <label>
          {t('name')}
          <input id="name" value={name} maxLength={40} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="check">
          <input id="external" type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
          {t('external')}
        </label>
        {!external && <video ref={previewRef} autoPlay playsInline muted className="preview" />}
        {!external && (
          <label>
            {t('camera')}
            <select value={devices.camera} onChange={(e) => setDevices({ ...devices, camera: e.target.value })}>
              <option value="">{t('default')}</option>
              {options('videoinput').map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || t('camera')}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('mic')}
          <select value={devices.microphone} onChange={(e) => setDevices({ ...devices, microphone: e.target.value })}>
            <option value="">{t('default')}</option>
            {options('audioinput').map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || t('mic')}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={!code || !secure}>
          {t('join')}
        </button>
      </form>
      <label>
        {t('language')}
        <select data-testid="language" value={lang} onChange={(e) => onLang(e.target.value as Lang)}>
          {Object.entries(names).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    </main>
  );
}
