import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionQuality, type Track } from 'livekit-client';
import { api, ApiError, type Mine, type Relay, type Seat } from './api';
import { useCall, type Devices, type Person } from './useCall';

const SEAT = 'onframe-collab-seat';
const MESSAGES: Record<string, string> = {
  bad_invite: '초대 링크가 잘못됐거나 만료됐습니다. 방장에게 새 링크를 받아 주세요.',
  lobby_full: '대기 인원이 많습니다. 잠시 뒤에 다시 시도해 주세요.',
  too_many_requests: '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.',
  name_required: '이름을 입력해 주세요.',
  rejected: '방장이 참가를 거절했습니다.',
  kicked: '방에서 내보내졌습니다.',
  closed: '합동 방송방이 종료됐습니다.',
  gone: '방에서 나왔습니다.',
};
const QUALITY: Record<ConnectionQuality, string> = {
  [ConnectionQuality.Excellent]: '좋음',
  [ConnectionQuality.Good]: '보통',
  [ConnectionQuality.Poor]: '불안정',
  [ConnectionQuality.Lost]: '끊김',
  [ConnectionQuality.Unknown]: '확인 중',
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
  const picture = person.screen ?? person.camera;
  return (
    <figure className={person.speaking ? 'tile speaking' : 'tile'} data-identity={person.identity}>
      {picture ? <Media track={picture} muted /> : <div className="nopicture">{person.name.slice(0, 2)}</div>}
      {person.audio.map((t) => (
        <Media key={t.sid} track={t} muted={false} />
      ))}
      <figcaption>
        {person.name}
        {person.self && ' (나)'}
        {!person.micOn && ' · 음소거'}
        <span className={`quality q-${person.quality}`}>{QUALITY[person.quality]}</span>
      </figcaption>
    </figure>
  );
}

function Addresses({ relay }: { relay: Relay }) {
  const rows: [string, string][] = [
    ['SRT', relay.srt],
    ['RTMP', relay.rtmp],
    ['WHIP 주소', relay.whip],
    ['WHIP 토큰', relay.whipToken],
  ];
  return (
    <section className="addresses">
      <h2>OBS 등에서 보낼 주소</h2>
      <p>하나만 골라 쓰세요. 방송에는 그 프로그램의 영상과 소리가 나가고, 이 화면은 대화에만 씁니다.</p>
      <p>프로그램 소리에 통화 소리가 섞이지 않게 “데스크톱 소리” 대신 프로그램별 소리 캡처를 쓰세요.</p>
      <p>방송 프로그램의 키프레임 간격은 1초로 맞추세요. 간격이 길면 방송에서 그만큼 늦게 나옵니다.</p>
      {rows.map(([name, value]) => (
        <label key={name}>
          {name}
          <span className="row">
            <input readOnly value={value} onFocus={(e) => e.target.select()} />
            <button onClick={() => void navigator.clipboard.writeText(value)}>복사</button>
          </span>
        </label>
      ))}
    </section>
  );
}

function Call(props: { mine: Mine; devices: Devices; external: boolean; onLeave: () => void }) {
  const { mine, devices, external, onLeave } = props;
  const [first] = useState({ url: mine.url!, token: mine.token! }); // a later token of the same seat must not reconnect
  const call = useCall({ ...first, seats: mine.seats ?? 4, talkOnly: external, devices });
  const canShare = !!navigator.mediaDevices?.getDisplayMedia;
  return (
    <main className="call" onClick={call.startAudio}>
      <header>
        <h1>{mine.roomName}</h1>
        <span data-testid="state">{call.state === 'connected' ? '연결됨' : call.state === 'reconnecting' ? '다시 연결하는 중' : call.state === 'connecting' ? '연결하는 중' : '끊김'}</span>
      </header>
      {call.error && <p className="error">{call.error}</p>}
      <div className="tiles">
        {call.people.map((p) => (
          <Tile key={p.identity} person={p} />
        ))}
      </div>
      {external && mine.relay && <Addresses relay={mine.relay} />}
      {external && mine.relayOff && <p className="error">지금은 외부 프로그램 영상을 받을 수 없습니다(중계 서버 꺼짐). 방장에게 알려 주세요.</p>}
      <nav>
        <button aria-pressed={call.media.mic} onClick={() => void call.toggle('mic')}>
          {call.media.mic ? '마이크 끄기' : '마이크 켜기'}
        </button>
        {!external && (
          <button aria-pressed={call.media.camera} onClick={() => void call.toggle('camera')}>
            {call.media.camera ? '카메라 끄기' : '카메라 켜기'}
          </button>
        )}
        {!external && canShare && (
          <button aria-pressed={call.media.screen} onClick={() => void call.toggle('screen')}>
            {call.media.screen ? '화면 공유 끄기' : '화면 공유'}
          </button>
        )}
        <button className="leave" onClick={onLeave}>
          나가기
        </button>
      </nav>
    </main>
  );
}

export function JoinPage() {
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
    setError(MESSAGES[why] ?? why);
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
        setError('카메라·마이크를 쓸 수 없습니다. 브라우저의 권한 설정을 확인해 주세요.');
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
      setError(MESSAGES[why] ?? why);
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
        <p data-testid="waiting">방장의 승인을 기다리는 중입니다.</p>
        <button onClick={leave}>취소</button>
      </main>
    );
  }
  const options = (kind: MediaDeviceKind) => list.filter((d) => d.kind === kind && d.deviceId);
  return (
    <main className="card">
      <h1>Onframe 합동 방송</h1>
      {!secure && <p className="error">이 주소에서는 카메라·마이크를 쓸 수 없습니다. https 주소로 접속해 주세요.</p>}
      {error && (
        <p className="error" data-testid="error">
          {error}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <label>
          이름
          <input id="name" value={name} maxLength={40} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="check">
          <input id="external" type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
          OBS 등 방송 프로그램으로 영상을 보냅니다 (여기서는 통화만)
        </label>
        {!external && <video ref={previewRef} autoPlay playsInline muted className="preview" />}
        {!external && (
          <label>
            카메라
            <select value={devices.camera} onChange={(e) => setDevices({ ...devices, camera: e.target.value })}>
              <option value="">기본</option>
              {options('videoinput').map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || '카메라'}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          마이크
          <select value={devices.microphone} onChange={(e) => setDevices({ ...devices, microphone: e.target.value })}>
            <option value="">기본</option>
            {options('audioinput').map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || '마이크'}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={!code || !secure}>
          참가 요청
        </button>
      </form>
    </main>
  );
}
