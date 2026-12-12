import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Render only: no DOM, API, database or Vitest setup. Effects run after commit
// in the browser; this catches geometry reads leaking into the render phase.
test('row position renders without measuring the table before commit', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), 'row-position-render-'));
  const outfile = join(directory, 'render.cjs');
  try {
    await build({
      absWorkingDir: root, bundle: true, platform: 'node', format: 'cjs', outfile,
      alias: { '@': join(root, 'src') }, jsx: 'automatic',
      stdin: { resolveDir: root, contents: `
        import { createElement } from 'react';
        import { renderToString } from 'react-dom/server';
        import { LanguageProvider } from './src/shared/i18n/LanguageContext';
        import { RowPositionBar } from './src/features/tables/components/TableFilters/RowPositionBar';
        export function render(container) {
          return renderToString(createElement(LanguageProvider, null, createElement(RowPositionBar, {
            pagination: { rowsCount: 100, rowsLimit: 50, currentPage: 4, totalPages: 20,
              totalRows: 1000, canLoadMore: true, minLoadedPage: 3 },
            scrollContainerRef: { current: container }, blocked: false, onGoToRow() {},
          })));
        }
      ` },
    });
    const { render } = createRequire(import.meta.url)(outfile);
    const container = {
      get scrollHeight() { throw new Error('Forced layout during render'); },
      get clientHeight() { throw new Error('Forced layout during render'); },
    };
    assert.match(render(container), /role="slider"/);
    assert.match(render(null), /role="slider"/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
