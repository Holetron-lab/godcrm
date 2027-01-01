import type { Room } from 'livekit-client';
import { z } from 'zod';
import { filesApi } from '@/features/files/api/filesApi';
import { apiClient } from '@/shared/utils/apiClient';

const transcript = z.object({ text: z.string() });
const responseSchema = z.object({
  success: z.literal(true),
  data: z.union([transcript, z.object({ data: transcript })]),
});

async function recognize(blob: Blob, spaceId: number, format: string) {
  const audio = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  const result = await apiClient.post('/ai/transcribe', {
    audio, format, language: 'ru', space_id: spaceId,
  }, { signal: AbortSignal.timeout(30000) });
  const { data } = responseSchema.parse(result);
  return ('text' in data ? data.text : data.data.text).trim() || '[неразборчиво]';
}

// Keep one continuous mix for playback. Only independent, voiced microphone
// clips go to Whisper. Identity is captured before a participant can leave.
export function recordCall(room: Room, spaceId: number, conversationId: number, caption: (line: string) => void) {
  const mimeType = ['audio/webm', 'audio/mp4', 'audio/ogg'].find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error('Запись недоступна в этом браузере');
  const format = mimeType === 'audio/mp4' ? 'm4a' : mimeType.split('/')[1];
  const clientId = crypto.randomUUID();
  const context = new AudioContext();
  const mix = context.createMediaStreamDestination();
  const recorder = new MediaRecorder(mix.stream, { mimeType, audioBitsPerSecond: 48000 });
  const chunks: Blob[] = [];
  const lines: { start: number; line: string }[] = [];
  const started = Date.now();
  const sources = new Map<MediaStreamTrack, () => void>();
  const pending = new Set<Promise<void>>();
  const finished = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };

  function add(track: MediaStreamTrack, name: string) {
    const stream = new MediaStream([track]);
    const input = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    input.connect(mix);
    input.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    function startClip() {
      const part = new MediaRecorder(stream, { mimeType });
      const opened = Date.now();
      let onset = 0;
      let last = 0;
      const buffers: Blob[] = [];
      part.ondataavailable = e => { if (e.data.size) buffers.push(e.data); };
      part.start();
      const stopped = new Promise<void>(resolve => { part.onstop = () => resolve(); });
      const job = stopped.then(async () => {
        if (!onset) return;
        const start = (onset - started) / 1000;
        const time = [Math.floor(start / 60), Math.floor(start % 60)].map(n => String(n).padStart(2, '0')).join(':');
        const text = buffers.length
          ? await recognize(new Blob(buffers, { type: mimeType }), spaceId, format).catch(() => '[ошибка распознавания]')
          : '[неразборчиво]';
        const line = `[${time}] ${name}: ${text}`;
        lines.push({ start, line });
        caption(line);
      });
      pending.add(job);
      void job.then(() => pending.delete(job));
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const now = Date.now();
        if (samples.some(value => Math.abs(value) > 0.015)) {
          onset ||= now;
          last = now;
        }
        if (now - opened >= 5000 || (onset && now - last >= 600)) {
          close();
          if (track.readyState === 'live') close = startClip();
        }
      }, 50);
      return () => {
        clearInterval(timer);
        if (part.state !== 'inactive') part.stop();
      };
    }
    let close = startClip();
    sources.set(track, () => {
      input.disconnect();
      close();
    });
  }

  function sync() {
    const tracks = new Set<MediaStreamTrack>();
    for (const person of [room.localParticipant, ...room.remoteParticipants.values()]) {
      for (const publication of person.audioTrackPublications.values()) {
        const track = publication.track?.mediaStreamTrack;
        if (!track || publication.source !== 'microphone' || publication.isMuted || track.readyState === 'ended') continue;
        tracks.add(track);
        if (!sources.has(track)) add(track, person.name || person.identity);
      }
    }
    for (const [track, close] of sources) {
      if (!tracks.has(track)) {
        close();
        sources.delete(track);
      }
    }
  }

  function release() {
    for (const close of sources.values()) close();
    sources.clear();
    if (recorder.state !== 'inactive') recorder.stop();
    void context.close();
  }
  try {
    sync();
    recorder.start(1000);
  } catch (error) {
    release();
    throw error;
  }

  function stop() {
    const duration = (Date.now() - started) / 1000;
    release();
    let fileId: string | undefined;
    return async () => {
      await finished;
      if (!chunks.length) throw new Error('Нет аудиоданных');
      if (!fileId) {
        const file = new File(chunks, `call-${started}.${format}`, { type: mimeType });
        const uploaded = await filesApi.upload([file], { spaceId, conversationId, visibility: 'private' });
        fileId = (Array.isArray(uploaded) ? uploaded[0] : uploaded)?.id;
        if (!fileId) throw new Error('Не удалось загрузить запись');
      }
      await Promise.all(pending);
      const dialogue = lines.sort((a, b) => a.start - b.start).map(item => item.line).join('\n\n');
      const response = await apiClient.post<{ success: boolean }>(`/chat/conversations/${conversationId}/voice-notes`, {
        client_id: clientId, file_id: fileId, call: true, duration,
        text: '📞 Запись звонка\n\n' + (dialogue || '[речь не обнаружена]'),
      }, { signal: AbortSignal.timeout(30000) });
      if (!response.success) throw new Error('Не удалось отправить запись');
    };
  }
  return { sync, stop };
}
