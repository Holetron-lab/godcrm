/**
 * callStore — module-level zustand store backing the web voice-call feature.
 * ADR-0059 §4.3.
 *
 * The LiveKit Room and the elapsed-time interval live OUTSIDE the React store
 * (closure-scoped here) so a panel switch or component remount cannot drop
 * the call. Components subscribe to state via the `useCallStore` selector
 * (or the `useCall*` selectors in `./useCall.ts`).
 */

import { recordCall } from './callRecording';
import { create } from 'zustand';
import type { Room, RemoteParticipant, LocalParticipant, Participant } from 'livekit-client';
import { apiClient } from '@/shared/utils/apiClient';

export type CallState = 'idle' | 'connecting' | 'connected' | 'error';

export interface CallParticipant {
  identity: string;
  name: string;
  isSpeaking: boolean;
  isLocal: boolean;
  isMuted: boolean;
}

interface TokenResponse {
  success?: boolean;
  data?: {
    token: string;
    url: string;
    room: string;
    identity: string;
    space_id: number;
    participants: Array<{ id: number; name: string }>;
  };
  // direct shape (some endpoints don't wrap in `data`)
  space_id?: number;
  token?: string;
  url?: string;
  room?: string;
  identity?: string;
}

export interface CallStoreState {
  state: CallState;
  roomName: string | null;
  conversationId: number | null;
  errorMessage: string | null;
  participants: CallParticipant[];
  elapsedSeconds: number;
  isMuted: boolean;
  isSpeakerOn: boolean;
  isRecording: boolean;
  caption: string;
  remoteRecorder: string | null;
  recordingError: string | null;
  delivery: 'sending' | 'failed' | null;
  retryDelivery: () => Promise<void>;
  discardDelivery: () => void;

  startCall: (conversationId: number, opts?: { withRecording?: boolean }) => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleSpeaker: () => Promise<void>;
  toggleRecording: () => Promise<void>;
}

// ─── Closure-scoped runtime references ────────────────────────────────────────
let room: Room | null = null;
let elapsedTimer: ReturnType<typeof setInterval> | null = null;
let callGeneration = 0;
let spaceId: number | undefined;
let recording: ReturnType<typeof recordCall> | undefined;
let deliver: (() => Promise<void>) | undefined;
const recordingTopic = 'call-recording';
// The first byte identifies the event, followed by UTF-8 for captions only.
const packet = { stop: 0, start: 1, caption: 2, query: 3 };
const playback = new Set<HTMLMediaElement>();

const INITIAL_STATE = {
  state: 'idle' as CallState,
  roomName: null,
  conversationId: null,
  errorMessage: null,
  participants: [] as CallParticipant[],
  elapsedSeconds: 0,
  isMuted: false,
  isSpeakerOn: true,
  isRecording: false,
  caption: '',
  remoteRecorder: null,
  recordingError: null,
};

function appendCaption(previous: string, line: string) {
  return [previous, line].join('\n').trim().split('\n').slice(-3).join('\n');
}

function stopElapsedTimer() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function buildParticipantList(currentRoom: Room): CallParticipant[] {
  const list: CallParticipant[] = [];
  const local = currentRoom.localParticipant;
  if (local) list.push(toParticipant(local, true));
  for (const remote of currentRoom.remoteParticipants.values()) {
    list.push(toParticipant(remote, false));
  }
  return list;
}

function toParticipant(p: Participant, isLocal: boolean): CallParticipant {
  return {
    identity: p.identity,
    name: p.name || p.identity,
    isSpeaking: p.isSpeaking,
    isLocal,
    isMuted: !(p as LocalParticipant | RemoteParticipant).isMicrophoneEnabled,
  };
}

export const useCallStore = create<CallStoreState>((set, get) => ({
  ...INITIAL_STATE,
  delivery: null,

  retryDelivery: async () => {
    if (!deliver || get().delivery === 'sending') return;
    set({ delivery: 'sending' });
    try {
      await deliver();
      deliver = undefined;
      set({ delivery: null });
    } catch {
      set({ delivery: 'failed' });
    }
  },

  discardDelivery: () => {
    if (get().delivery !== 'failed') return;
    deliver = undefined;
    set({ delivery: null });
  },

  startCall: async (conversationId, opts) => {
    const current = get();
    if (current.state !== 'idle' && current.state !== 'error') {
      // Already in a call — no-op rather than double-connect.
      return;
    }
    const generation = ++callGeneration;
    set({ ...INITIAL_STATE, state: 'connecting', conversationId });

    try {
      const tokenResp = await apiClient.post<TokenResponse>(
        `/chat/conversations/${conversationId}/call/token`,
        {},
      );
      if (generation !== callGeneration) return;
      const payload = tokenResp.data ?? tokenResp;
      spaceId = Number(payload.space_id);
      const token = payload.token;
      const url = payload.url;
      const roomName = payload.room;
      if (!token || !url || !roomName) {
        throw new Error('Token endpoint returned incomplete payload');
      }

      // Lazy-import the LiveKit SDK so non-call routes don't pay the
      // bundle cost up-front.
      const { Room, RoomEvent, AudioPresets } = await import('livekit-client');

      if (generation !== callGeneration) return;
      const lkRoom = new Room({
        adaptiveStream: false,
        dynacast: false,
        publishDefaults: { dtx: true, audioPreset: AudioPresets.speech },
      });
      room = lkRoom;

      const refreshParticipants = () => {
        if (room !== lkRoom) return;
        recording?.sync();
        const list = buildParticipantList(lkRoom);
        set({ participants: list });
      };

      const announce = () => {
        if (room === lkRoom && recording) {
          void lkRoom.localParticipant.publishData(Uint8Array.of(packet.start), { reliable: true, topic: recordingTopic })
            .catch(() => set({ recordingError: 'Не удалось сообщить участникам о записи' }));
        }
      };
      lkRoom.on(RoomEvent.ParticipantConnected, () => { refreshParticipants(); announce(); });
      lkRoom.on(RoomEvent.Reconnected, () => {
        if (room !== lkRoom) return;
        refreshParticipants();
        if (recording) return announce();
        set({ remoteRecorder: null, caption: '' });
        void lkRoom.localParticipant.publishData(Uint8Array.of(packet.query), { reliable: true, topic: recordingTopic })
          .catch(() => set({ recordingError: 'Не удалось проверить статус записи' }));
      });
      lkRoom.on(RoomEvent.ParticipantDisconnected, person => {
        if (room !== lkRoom) return;
        if (get().remoteRecorder === person.identity) set({ remoteRecorder: null, caption: '' });
        refreshParticipants();
      });
      lkRoom.on(RoomEvent.DataReceived, (bytes, person, _kind, topic) => {
        if (room !== lkRoom || !person || topic !== recordingTopic) return;
        if (bytes[0] === packet.query) return announce();
        if (bytes[0] === packet.start) {
          // Simultaneous starts converge on a single recorder.
          if (recording && lkRoom.localParticipant.identity < person.identity) return announce();
          if (recording) {
            recording.stop();
            recording = undefined;
          }
          set({ isRecording: false, remoteRecorder: person.identity });
        }
        if (bytes[0] === packet.stop && get().remoteRecorder === person.identity) set({ remoteRecorder: null, caption: '' });
        if (bytes[0] === packet.caption && get().remoteRecorder === person.identity) {
          set({ caption: appendCaption(get().caption, new TextDecoder().decode(bytes.subarray(1, 4096))) });
        }
      });
      lkRoom.on(RoomEvent.TrackSubscribed, track => {
        if (track.kind !== 'audio' || room !== lkRoom) return;
        const element = track.attach();
        element.muted = !get().isSpeakerOn;
        playback.add(element);
        refreshParticipants();
      });
      lkRoom.on(RoomEvent.TrackUnsubscribed, track => {
        for (const element of track.detach()) playback.delete(element);
        refreshParticipants();
      });
      lkRoom.on(RoomEvent.LocalTrackPublished, refreshParticipants);
      lkRoom.on(RoomEvent.LocalTrackUnpublished, refreshParticipants);
      lkRoom.on(RoomEvent.TrackMuted, refreshParticipants);
      lkRoom.on(RoomEvent.TrackUnmuted, refreshParticipants);
      lkRoom.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        const speakingIds = new Set(speakers.map((s) => s.identity));
        set((s) => ({
          participants: s.participants.map((p) => ({
            ...p,
            isSpeaking: speakingIds.has(p.identity),
          })),
        }));
      });
      lkRoom.on(RoomEvent.Disconnected, () => {
        // Called by both server-initiated and client-initiated disconnects.
        if (room === lkRoom && get().state === 'connected') void get().endCall();
      });

      await lkRoom.connect(url, token);
      if (room !== lkRoom) return;
      await lkRoom.localParticipant.setMicrophoneEnabled(true);
      if (room !== lkRoom) return;

      set({
        state: 'connected',
        roomName,
        participants: buildParticipantList(lkRoom),
      });

      stopElapsedTimer();
      elapsedTimer = setInterval(() => {
        set((s) => ({ elapsedSeconds: s.elapsedSeconds + 1 }));
      }, 1000);

      if (opts?.withRecording) await get().toggleRecording();
    } catch (err) {
      if (generation !== callGeneration) return;
      const msg = err instanceof Error ? err.message : String(err);
      const friendly = /permission|denied|NotAllowed/i.test(msg)
        ? 'Нет доступа к микрофону. Разрешите доступ в настройках браузера.'
        : msg;
      const failedRoom = room;
      room = null;
      if (failedRoom) {
        try {
          await failedRoom.disconnect();
        } catch {
          /* noop */
        }
      }
      stopElapsedTimer();
      set({ state: 'error', errorMessage: friendly });
    }
  },

  endCall: async () => {
    callGeneration++;
    stopElapsedTimer();
    if (recording) void get().toggleRecording();
    const endingRoom = room;
    room = null;
    playback.clear();
    set({ ...INITIAL_STATE });
    await endingRoom?.disconnect().catch(() => {});
  },

  toggleMute: async () => {
    if (!room) return;
    const next = !get().isMuted;
    try {
      await room.localParticipant.setMicrophoneEnabled(!next);
      set({ isMuted: next });
    } catch {
      /* permission revoked mid-call — leave state as-is */
    }
  },

  toggleSpeaker: async () => {
    const isSpeakerOn = !get().isSpeakerOn;
    for (const element of playback) element.muted = !isSpeakerOn;
    set({ isSpeakerOn });
  },

  toggleRecording: async () => {
    const { conversationId, state, remoteRecorder, delivery } = get();
    if (!room || !conversationId || state !== 'connected' || delivery) return;
    const local = room.localParticipant;
    const send = (payload: Uint8Array<ArrayBuffer>) =>
      local.publishData(payload, { reliable: true, topic: recordingTopic });
    if (recording) {
      deliver = recording.stop();
      recording = undefined;
      set({ isRecording: false, caption: '', recordingError: null });
      void send(Uint8Array.of(packet.stop)).catch(() => {});
      await get().retryDelivery();
      return;
    }
    if (remoteRecorder) return;
    if (!spaceId) {
      set({ recordingError: 'Не определено пространство звонка' });
      return;
    }
    let session: ReturnType<typeof recordCall> | undefined;
    try {
      session = recordCall(room, spaceId, conversationId, line => {
        if (recording !== session) return;
        set({ caption: appendCaption(get().caption, line) });
        void send(new TextEncoder().encode(String.fromCharCode(packet.caption) + line)).catch(() => {});
      });
      recording = session;
      set({ isRecording: true, caption: '', recordingError: null });
      await send(Uint8Array.of(packet.start));
    } catch {
      if (recording !== session) return;
      if (recording) {
        recording.stop();
        recording = undefined;
      }
      set({ isRecording: false, caption: '', recordingError: 'Не удалось начать запись. Проверьте подключение и поддержку записи в браузере.' });
    }
  },
}));
