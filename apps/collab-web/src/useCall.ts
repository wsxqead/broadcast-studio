// The guest's side of the call: connects with the token, publishes camera / microphone / screen and reports
// who else is there. Others are watched in the low layer: nobody here composes a broadcast.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionQuality,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  VideoPresets,
  VideoQuality,
  type Participant,
  type RemoteTrackPublication,
} from 'livekit-client';

export interface Devices {
  camera: string; // device id, '' = default
  microphone: string;
}
export interface Person {
  identity: string;
  name: string;
  self: boolean;
  speaking: boolean;
  quality: ConnectionQuality;
  micOn: boolean;
  camera?: Track;
  screen?: Track;
  audio: Track[];
}
export type CallState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

/** What a camera is sent as: smaller pictures when the room has more seats. */
export function publishPreset(seats: number): VideoPreset {
  return seats > 4 ? VideoPresets.h540 : VideoPresets.h720;
}

function person(p: Participant, self: boolean): Person {
  const out: Person = {
    identity: p.identity,
    name: p.name || p.identity,
    self,
    speaking: p.isSpeaking,
    quality: p.connectionQuality,
    micOn: p.isMicrophoneEnabled,
    audio: [],
  };
  for (const publication of p.trackPublications.values()) {
    const track = publication.track;
    if (!track || publication.isMuted) continue;
    if (publication.source === Track.Source.Camera) out.camera = track;
    else if (publication.source === Track.Source.ScreenShare) out.screen = track;
    else if (!self) out.audio.push(track); // never play ourselves back
  }
  return out;
}

export function useCall(options: { url: string; token: string; seats: number; talkOnly: boolean; devices: Devices }) {
  const { url, token, seats, talkOnly, devices } = options;
  const roomRef = useRef<Room | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [state, setState] = useState<CallState>('connecting');
  const [error, setError] = useState('');
  const [media, setMedia] = useState({ mic: false, camera: false, screen: false });

  useEffect(() => {
    const preset = publishPreset(seats);
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { deviceId: devices.camera || undefined, resolution: preset.resolution },
      audioCaptureDefaults: { deviceId: devices.microphone || undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      publishDefaults: {
        videoEncoding: preset.encoding,
        videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
        screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: 15 },
      },
    });
    roomRef.current = room;
    const refresh = () => {
      const local = room.localParticipant;
      setPeople([person(local, true), ...[...room.remoteParticipants.values()].map((p) => person(p, false))]);
      setMedia({ mic: local.isMicrophoneEnabled, camera: local.isCameraEnabled, screen: local.isScreenShareEnabled });
    };
    const lowLayer = (publication: RemoteTrackPublication) => {
      if (publication.source === Track.Source.Camera) publication.setVideoQuality(VideoQuality.LOW);
    };
    const events = [
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ActiveSpeakersChanged,
      RoomEvent.ConnectionQualityChanged,
    ] as const;
    for (const e of events) room.on(e, refresh);
    room
      .on(RoomEvent.TrackSubscribed, (_track, publication) => lowLayer(publication))
      .on(RoomEvent.Reconnecting, () => setState('reconnecting'))
      .on(RoomEvent.Reconnected, () => {
        setState('connected');
        refresh();
      })
      .on(RoomEvent.Disconnected, () => setState('disconnected'));

    let gone = false;
    void (async () => {
      try {
        await room.connect(url, token);
        if (gone) return;
        setState('connected');
        await room.startAudio().catch(() => undefined);
        await room.localParticipant.setMicrophoneEnabled(true);
        if (!talkOnly) await room.localParticipant.setCameraEnabled(true);
      } catch (e) {
        if (!gone) setError(e instanceof Error ? e.message : String(e));
      }
      if (!gone) refresh();
    })();
    return () => {
      gone = true;
      roomRef.current = null;
      void room.disconnect();
    };
  }, [url, token, seats, talkOnly, devices.camera, devices.microphone]);

  const toggle = useCallback(async (what: 'mic' | 'camera' | 'screen') => {
    const local = roomRef.current?.localParticipant;
    if (!local) return;
    setError('');
    try {
      if (what === 'mic') await local.setMicrophoneEnabled(!local.isMicrophoneEnabled);
      else if (what === 'camera') await local.setCameraEnabled(!local.isCameraEnabled);
      else await local.setScreenShareEnabled(!local.isScreenShareEnabled, { audio: true, contentHint: 'detail' });
      setMedia({ mic: local.isMicrophoneEnabled, camera: local.isCameraEnabled, screen: local.isScreenShareEnabled });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  return { people, state, error, media, toggle, startAudio: () => void roomRef.current?.startAudio() };
}
