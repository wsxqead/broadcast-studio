// What a browser source of the host shows: one participant's camera (or shared screen) filling the page, with
// that participant's sound. It only subscribes, to that one person, and asks for the full-quality layer.
// Address: /source#r=<room>&p=<participant>&k=<source key>&v=camera|screen
import { Room, RoomEvent, Track, VideoQuality, type RemoteParticipant, type RemoteTrackPublication } from 'livekit-client';
import { api } from './api';

interface SourceInfo {
  status: string;
  url?: string;
  watch?: string;
  token?: string;
}

export function startSourcePage(root: HTMLElement): void {
  const q = new URLSearchParams(location.hash.slice(1));
  const screen = q.get('v') === 'screen';
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true; // the sound comes from the audio element below
  const audio = document.createElement('audio');
  audio.autoplay = true;
  root.className = 'source';
  root.append(video, audio);
  video.style.visibility = 'hidden';

  const wantVideo = screen ? Track.Source.ScreenShare : Track.Source.Camera;
  const wantAudio = screen ? Track.Source.ScreenShareAudio : Track.Source.Microphone;
  let room: Room | null = null;
  let watched = '';

  const take = (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
    if (participant.identity !== watched) return;
    if (publication.source !== wantVideo && publication.source !== wantAudio) return;
    publication.setSubscribed(true);
    if (publication.source === wantVideo) publication.setVideoQuality(VideoQuality.HIGH);
  };
  const clear = () => {
    video.srcObject = null;
    video.style.visibility = 'hidden';
    audio.srcObject = null;
  };

  const connect = async (): Promise<void> => {
    const info = await api<SourceInfo>('POST', '/api/source', { roomId: q.get('r'), participantId: q.get('p'), key: q.get('k') });
    if (info.status !== 'approved' || !info.url || !info.token) {
      document.title = `source:${info.status}`;
      return;
    }
    watched = info.watch!;
    const next = new Room({ adaptiveStream: false });
    next
      .on(RoomEvent.TrackPublished, take)
      .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (participant.identity !== watched) return;
        track.attach(publication.source === wantVideo ? video : audio);
        if (publication.source === wantVideo) video.style.visibility = publication.isMuted ? 'hidden' : 'visible';
      })
      .on(RoomEvent.TrackUnsubscribed, (track, publication) => {
        track.detach();
        if (publication.source === wantVideo) video.style.visibility = 'hidden';
      })
      // A camera switched off must not leave its last frame on the air.
      .on(RoomEvent.TrackMuted, (publication, participant) => {
        if (participant.identity === watched && publication.source === wantVideo) video.style.visibility = 'hidden';
      })
      .on(RoomEvent.TrackUnmuted, (publication, participant) => {
        if (participant.identity === watched && publication.source === wantVideo) video.style.visibility = 'visible';
      })
      .on(RoomEvent.ParticipantDisconnected, (participant) => {
        if (participant.identity === watched) clear();
      })
      .on(RoomEvent.Disconnected, () => {
        clear();
        if (room === next) room = null;
      });
    room = next;
    await next.connect(info.url, info.token, { autoSubscribe: false });
    for (const participant of next.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) take(publication as RemoteTrackPublication, participant);
    }
    document.title = 'source:connected';
  };

  // Joins again after the server or the network went away, and leaves when the participant was removed.
  const keep = async (): Promise<void> => {
    try {
      if (!room) await connect();
    } catch {
      room = null;
      document.title = 'source:retrying';
    }
    window.setTimeout(() => void keep(), 2000);
  };
  void keep();
}
