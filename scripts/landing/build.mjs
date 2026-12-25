import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { fingerprint } from '../../deploy-bot/landing-artifact.mjs';

export async function buildLanding(sha, outDir) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Expected full SHA');
  const config = {
    configFile: false, publicDir: false, envFile: false,
    resolve: { alias: { '@': resolve('src') } },
    define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json')).version) },
  };
  // Pre-render the same view for non-JS readers, without loading backend/database modules.
  const ssr = mkdtempSync(resolve('.landing-ssr-'));
  let body;
  try {
    await build({ ...config, plugins: [react()], build: {
      ssr: 'scripts/landing/render.tsx', outDir: ssr,
      rollupOptions: { output: { entryFileNames: 'render.mjs' } },
    } });
    body = (await import(pathToFileURL(resolve(ssr, 'render.mjs')))).render();
    if (!body.includes('<h1') || !body.includes('id="faq"')) throw Error('Missing crawler content');
  } finally {
    rmSync(ssr, { recursive: true, force: true });
  }
  await build({
    ...config, base: '/_landing/' + sha + '/',
    plugins: [react(), {
      name: 'landing-entry',
      transformIndexHtml: { order: 'pre', handler(html) {
        if (!html.includes('/src/main.tsx')) throw Error('Unexpected index template');
        return html.replace('/src/main.tsx', '/scripts/landing/client.tsx')
          .replace('</head>', '<link rel="canonical" href="https://godcrm.ai/">\n</head>');
      } },
    }],
    build: { outDir, emptyOutDir: false },
  });
  const file = resolve(outDir, 'index.html');
  const html = readFileSync(file, 'utf8');
  if (!html.includes('<div id="root"></div>')) throw Error('Missing root');
  writeFileSync(file, html.replace('<div id="root"></div>', () => '<div id="root">' + body + '</div>'));
  return fingerprint(outDir, sha);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  const clean = () => {
    if (git('status', '--porcelain') || git('rev-parse', 'HEAD') !== sha) throw Error('Clean snapshot required');
  };
  clean();
  const outDir = resolve('scripts/landing/dist', sha);
  const digest = await buildLanding(sha, outDir);
  clean();
  process.stdout.write(JSON.stringify({ sha, digest, outDir }) + '\n');
}
