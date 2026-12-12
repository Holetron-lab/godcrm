const LABELS = {
  en: { sorting: 'Sorting', column: 'Sort by', direction: 'Direction', none: 'No sorting', asc: 'Ascending', desc: 'Descending', save: 'Save' },
  ru: { sorting: 'Сортировка', column: 'Столбец', direction: 'Направление', none: 'Без сортировки', asc: 'По возрастанию', desc: 'По убыванию', save: 'Сохранить' },
};

export function sortingReadback(value, columnId, direction) {
  if (!Array.isArray(value) || !value.length) return false;
  let selected = 0;
  for (const column of value) {
    if (!column || (typeof column.id !== 'number' && typeof column.id !== 'string')) return false;
    let config = column.config ?? {};
    if (typeof config === 'string') {
      try { config = JSON.parse(config); } catch { return false; }
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
    const current = config.defaultSort;
    if (String(column.id) === String(columnId)) {
      if (direction === null ? current !== undefined : current !== direction) return false;
      selected += 1;
    } else if (current !== undefined) return false;
  }
  return selected === 1;
}

export async function runSorting({ page, registry, fixture, locale, operation, checks, axe }) {
  const labels = LABELS[locale];
  if (!labels || !Number.isInteger(fixture?.table_id) || !Number.isInteger(fixture?.column_id)) throw Error('fixture');
  const tableUrl = `${registry.origin}/tables/${fixture.table_id}`;
  const columnsUrl = `${registry.origin}/api/v3/tables/${fixture.table_id}/columns`;
  const open = async () => {
    const actions = page.locator(registry.selectors.actions_menu).first();
    if (await actions.count()) await actions.click();
    await page.locator(registry.selectors.edit_table).first().click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
  };
  const choose = async (control, name) => {
    await control.click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const readback = async expected => {
    const columns = await page.evaluate(async url => {
      try {
        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) return null;
        const body = await response.json();
        return body.success === true ? body.data : null;
      } catch { return null; }
    }, columnsUrl);
    if (!sortingReadback(columns, fixture.column_id, expected)) throw Error('readback');
  };
  const save = async action => {
    await operation(action, async () => {
      await page.getByRole('button', { name: labels.save, exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    });
  };

  await operation('navigate', () => page.goto(tableUrl, { waitUntil: 'domcontentloaded' }));
  await operation('open_drawer', open);
  const group = page.getByRole('group', { name: labels.sorting, exact: true });
  await group.waitFor({ state: 'visible' });
  await page.addScriptTag({ content: axe.source });
  const a11y = await group.evaluate(async element => {
    const result = await window.axe.run(element);
    return { violations: result.violations.length, incomplete: result.incomplete.length, passes: result.passes.length };
  });
  checks.push({ target: 'table', rule: 'axe', passed: a11y.violations === 0 && a11y.incomplete === 0 && a11y.passes > 0,
    count: a11y.violations + a11y.incomplete });

  const column = group.getByRole('combobox', { name: labels.column });
  const direction = group.getByRole('combobox', { name: labels.direction });
  await choose(column, 'Status');
  await choose(direction, labels.desc);
  await save('save_sorting');
  await operation('readback_sorting', () => readback('desc'));

  await operation('navigate', () => page.reload({ waitUntil: 'domcontentloaded' }));
  await operation('open_drawer', open);
  await column.filter({ hasText: 'Status' }).waitFor({ state: 'visible' });
  await direction.filter({ hasText: labels.desc }).waitFor({ state: 'visible' });
  await choose(column, labels.none);

  const routePattern = `**/api/v3/tables/${fixture.table_id}/columns/*`;
  let failed = false;
  const failOnce = async route => {
    if (!failed && route.request().method() === 'PATCH') {
      failed = true;
      await route.abort('failed');
    } else await route.continue();
  };
  await page.route(routePattern, failOnce);
  await page.getByRole('button', { name: labels.save, exact: true }).click();
  await page.getByRole('alert').waitFor({ state: 'visible' });
  if (!failed || !(await column.textContent())?.includes(labels.none)) throw Error('retry_draft');
  await page.unroute(routePattern, failOnce);
  await save('retry_sorting');
  await operation('readback_sorting', () => readback(null));
  checks.push({ target: 'table', rule: 'sorting', passed: true, count: 4 });
}
