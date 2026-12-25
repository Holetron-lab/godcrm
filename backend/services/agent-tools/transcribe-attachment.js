import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { dbGet, safeJsonParse } from '../../database/connection.js';
import { canAccessHistoricalChat } from '../chat/historical-access.js';
import { getSecret } from '../secrets/getSecret.js';
import { requestWhisper } from '../whisper.js';

const id = z.number().int().positive();
const job = z.object({ source: z.literal('mcp'), agentId: id, jobId: id, spaceId: id });
const input = z.strictObject({
  message_id: id,
  attachment_index: z.number().int().min(0).max(9).default(0),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional()
});
const formats = { mp4: 'mov', m4a: 'mov', mp3: 'mp3', webm: 'matroska', wav: 'wav', ogg: 'ogg', flac: 'flac' };

export async function transcribeAttachment(args, userId, context) {
  const scope = job.safeParse(context);
  const parsed = input.safeParse(args);
  if (!scope.success) return { error: 'Active MCP agent job required' };
  if (!parsed.success) return { error: 'Invalid transcription arguments' };
  const { jobId, agentId, spaceId } = scope.data;
  const { message_id, attachment_index, language } = parsed.data;
  const denied = { error: 'Audio attachment unavailable in this job' };
  try {
    const message = await dbGet(
      `SELECT m.attachments, m.sender_id, m.conversation_id FROM agent_jobs j
       JOIN conversations c ON c.id = j.conversation_id
       JOIN messages m ON m.conversation_id = j.conversation_id
       WHERE j.id = $1 AND j.agent_row_id = $2 AND c.space_id = $3 AND m.id = $4
         AND j.status = 'processing' AND (m.role = 'user' OR
           (m.role = 'system' AND m.sender_type = 'system' AND m.metadata->>'type' IN ('voice_note', 'call')))
         AND COALESCE(m.is_deleted, 0) = 0`,
      [jobId, agentId, spaceId, message_id]
    );
    if (!message || !(await canAccessHistoricalChat(message.conversation_id, userId, context))) return denied;
    const attachments = safeJsonParse(message.attachments, []);
    const url = Array.isArray(attachments) && attachments[attachment_index]?.url;
    const match =
      typeof url === 'string' &&
      /^\/uploads\/spaces\/(\d+)\/(file_\d+_[a-f0-9]{16}\.(mp4|m4a|mp3|webm|wav|ogg|flac))$/i.exec(url);
    if (!match || match[1] !== String(spaceId)) return denied;
    const file = await dbGet(
      `SELECT name FROM files WHERE url = $1 AND space_id = $2 AND uploaded_by = $3 AND storage_provider_id = 'local'`,
      [url, spaceId, message.sender_id]
    );
    if (file?.name !== match[2]) return denied;
    const path = join(process.env.UPLOAD_PATH || '/var/lib/business-crm-data/uploads', 'spaces', match[1], file.name);
    if ((await realpath(path)) !== path) return denied;
    const apiKey = await getSecret('openai_api_key', 'OPENAI_API_KEY');
    if (!apiKey) return { error: 'Whisper key unavailable' };

    // Force the container, disallow network protocols and reject overflow instead of truncating.
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        formats[match[3].toLowerCase()],
        '-i',
        path,
        '-map',
        '0:a:0',
        '-vn',
        '-map_metadata',
        '-1',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-b:a',
        '48k',
        '-f',
        'mp3',
        'pipe:1'
      ],
      { encoding: 'buffer', timeout: 60000, maxBuffer: 25 * 1024 * 1024, env: { PATH: process.env.PATH } }
    );
    if (!stdout.length) return { error: 'Empty audio' };
    const response = await requestWhisper(stdout, 'mp3', language, apiKey, undefined, AbortSignal.timeout(180000));
    if (!response.ok) {
      await response.body?.cancel();
      return { error: `Whisper request failed (${response.status})` };
    }
    const result = z.object({ text: z.string().trim().min(1) }).safeParse(await response.json());
    if (!result.success) return { error: 'No transcript returned' };
    return { text: result.data.text, language: language || 'auto' };
  } catch {
    return { error: 'Audio conversion or transcription failed' };
  }
}
