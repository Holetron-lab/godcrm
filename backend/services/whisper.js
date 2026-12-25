export function requestWhisper(audioBuffer, format, language, apiKey, apiUrl = 'https://api.openai.com/v1', signal) {
  const mimeTypes = {
    webm: 'audio/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/m4a',
    ogg: 'audio/ogg',
    flac: 'audio/flac'
  };
  const mimeType = mimeTypes[format] || 'audio/webm';

  const formData = new FormData();
  formData.append('file', new Blob([audioBuffer], { type: mimeType }), `audio.${format}`);
  formData.append('model', 'whisper-1');
  if (language) formData.append('language', language);

  const whisperUrl = `${apiUrl.replace(/\/$/, '')}/audio/transcriptions`;

  return fetch(whisperUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
    signal
  });
}
