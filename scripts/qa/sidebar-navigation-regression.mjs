import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Execute the real route-expansion effect without booting the app or a database.
const source = ts.createSourceFile('Layout.tsx', readFileSync(new URL('../../src/shared/components/layout/Layout.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useEffect'
    && node.arguments[0]?.getText(source).includes('let targetSpaceIdToExpand')) effect = node.arguments[0];
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(effect, 'Find route expansion effect');
const compiled = ts.transpile(`const effect = ${effect.getText(source)}; effect();`, { target: ts.ScriptTarget.ES2022 });
const run = new Function('location', 'spaces', 'projects', 'tables', 'currentWidget', 'setExpandedSpaces', 'setExpandedProjects', compiled);
let spaces = new Set([1, 2]);
let projects = new Set([5, 6]);
const navigate = (pathname, widget = null) => run(
  { pathname }, [{ id: 1 }, { id: 2 }], [{ id: 5, space_id: 1 }, { id: 6, space_id: 2 }],
  [{ id: 20, projectId: 5 }], widget,
  next => { spaces = typeof next === 'function' ? next(spaces) : next; },
  next => { projects = typeof next === 'function' ? next(projects) : next; },
);
for (const path of ['/tables/20', '/projects/6/dashboard', '/spaces/1/dashboard', '/help', '/widgets/10']) {
  navigate(path);
  assert.deepEqual([...spaces], [1, 2], `${path}: preserve expanded spaces`);
  assert.deepEqual([...projects], [5, 6], `${path}: preserve expanded projects`);
}
projects = new Set([6]);
navigate('/widgets/10', { id: 10, project_id: 5 });
assert.deepEqual([...projects], [6, 5], 'Reveal destination without collapsing another project');
console.log('PASS: sidebar expansion survives table, project, space, help and pending widget navigation');
