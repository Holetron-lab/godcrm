import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const hash = data => createHash('sha256').update(data).digest('hex');

// Only immutable Vite output goes into nginx's namespace. No link traversal,
// source maps, .env, runtime config, receipts or arbitrary public/ files.
export function fingerprint(dir, sha) {
  const assets = join(dir, 'assets');
  if (!/^[a-f0-9]{40}$/.test(sha) || !lstatSync(dir).isDirectory() ||
      !lstatSync(assets).isDirectory() || readdirSync(dir).sort().join('|') !== 'assets|index.html') {
    throw Error('Invalid landing tree');
  }
  const names = readdirSync(assets).sort();
  if (names.some(name => !/^[\w.-]+-[\w-]{8,}\.(js|css|woff2?|png|svg|webp)$/.test(name))) {
    throw Error('Unexpected landing asset');
  }
  const files = ['index.html', ...names.map(name => 'assets/' + name)];
  const manifest = files.map(file => {
    const path = join(dir, file);
    if (!lstatSync(path).isFile()) throw Error('Landing requires regular files');
    return [file, hash(readFileSync(path))];
  });
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  for (const ext of ['js', 'css']) {
    if (!names.some(n => n.endsWith('.' + ext) && html.includes('"/_landing/' + sha + '/assets/' + n + '"'))) {
      throw Error('Missing SHA-bound ' + ext);
    }
  }
  return hash(JSON.stringify([sha, manifest]));
}
