import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

export const BLOCK = 4 * 1024 * 1024;
export const sha256 = v => createHash('sha256').update(v).digest();
export function contentHash(bytes) {
  const hash = createHash('sha256');
  for (let i = 0; i < bytes.length; i += BLOCK) hash.update(sha256(bytes.subarray(i, i + BLOCK)));
  return hash.digest('hex');
}
export async function fileHash(path) {
  const f = await open(path, 'r');
  const hash = createHash('sha256');
  try {
    const buffer = Buffer.alloc(BLOCK);
    for (;;) {
      let count = 0;
      while (count < BLOCK) {
        const { bytesRead } = await f.read(buffer, count, BLOCK - count, null);
        if (!bytesRead) break;
        count += bytesRead;
      }
      if (!count) break;
      hash.update(sha256(buffer.subarray(0, count)));
    }
    return hash.digest('hex');
  } finally { await f.close(); }
}
export function json(value) { return Buffer.from(JSON.stringify(value, null, 2) + '\n'); }
export function stablePath(root, recording) {
  const id = String(recording.id || '');
  if (!id) throw new Error('Missing recording ID');
  const date = new Date(recording.recording_at || recording.created_at || '');
  const valid = Number.isFinite(date.valueOf());
  const iso = valid ? date.toISOString().slice(0, 10) : 'undated';
  const safeId = sha256(id).toString('hex');
  return `${root}/${valid ? iso.slice(0,4) + '/' + iso.slice(5,7) : 'Undated'}/${iso}-${safeId}`;
}
export function rootPath(root) {
  const normalized = (root || '/Pocket Recordings').replace(/\/+$/, '');
  if (!normalized.startsWith('/') || normalized.split('/').slice(1).some(p => !p || p === '.' || p === '..' || /[\\\r\n\x00]/.test(p))) throw new Error('Invalid DROPBOX_ROOT');
  return normalized;
}
export function extractAudioUrl(data) {
  let url;
  if (typeof data === 'string') url = data;
  else if (data && typeof data === 'object') {
    url = data.url ?? data.audio_url ?? data.download_url ?? data.audioUrl ?? data.downloadUrl ?? data.presigned_url ?? data.signed_url ?? data.presignedUrl ?? data.signedUrl ?? data.audio_download_url;
    if (!url && data.audio) return extractAudioUrl(data.audio);
  }
  if (typeof url !== 'string') throw new Error('Pocket audio URL missing or unrecognized');
  let u;
  try { u = new URL(url); } catch { throw new Error('Pocket audio URL is invalid'); }
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('Pocket audio URL must be HTTPS');
  return url;
}
const MIME = {'audio/mpeg':'mp3','audio/mp4':'m4a','audio/x-m4a':'m4a','audio/aac':'aac','audio/wav':'wav','audio/x-wav':'wav','audio/ogg':'ogg','audio/opus':'opus','audio/flac':'flac','audio/webm':'webm','audio/amr':'amr','video/mp4':'mp4','audio/x-caf':'caf'};
const EXT = /\.(mp3|m4a|aac|wav|ogg|opus|flac|webm|amr|mp4|caf|aiff|aif|wma|mpeg|m4b|mka|oga|3gp)$/i;
export function audioInfo(headers, url) {
  const cd = headers.get('content-disposition') ?? '';
  let name = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  if (name) { try { name = decodeURIComponent(name); } catch { name = undefined; } }
  name ??= cd.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ?? cd.match(/filename\s*=\s*([^;\s]+)/i)?.[1];
  if (!name) { try { name = decodeURIComponent(new URL(url).pathname.split('/').at(-1)); } catch {} }
  const mime = (headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (/^(text\/|application\/(json|xml|problem\+json))/.test(mime)) throw new Error('Pocket audio response is not audio');
  const extension = name?.match(EXT)?.[1]?.toLowerCase() || MIME[mime] || 'bin';
  return { filename: `recording.${extension}`, originalFilename: name || null, contentType: mime || null };
}
export function renderTranscript(transcript) {
  if (typeof transcript === 'string') return transcript + '\n';
  if (Array.isArray(transcript?.segments)) return transcript.segments.map(s => {
    const time = s.start === undefined ? '' : `[${s.start}] `;
    const speaker = s.speakerName || s.speaker;
    const original = s.originalText && s.originalText !== s.text ? `\nOriginal: ${s.originalText}` : '';
    return `${time}${speaker ? speaker + ': ' : ''}${s.text ?? s.originalText ?? ''}${original}`;
  }).join('\n\n') + '\n';
  return renderValue(transcript) + '\n';
}
export function renderValue(value, depth = 1) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return value.map(v => typeof v === 'object' ? renderValue(v, depth) : `- ${String(v)}`).join('\n\n');
  return Object.entries(value).map(([k,v]) => `${'#'.repeat(Math.min(depth,6))} ${k}\n\n${renderValue(v,depth+1)}`).join('\n\n');
}
export function available(v) { return v !== null && v !== undefined && !(Array.isArray(v) && !v.length) && !(typeof v === 'string' && !v.trim()) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length); }
export function revision(rec) { return rec.updated_at || null; }
export function needsSync(rec, state, force = false) {
  return force || !state || !state.complete || !revision(rec) || state.revision !== revision(rec);
}
