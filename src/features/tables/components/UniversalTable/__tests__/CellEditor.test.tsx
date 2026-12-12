import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CellEditor } from '../CellEditor';
import type { ColumnModel } from '../../../types/table.types';

vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

const column: ColumnModel = {
  id: 'text', tableId: 'table', name: 'text', displayName: 'Description', type: 'text', config: {},
  isRequired: false, isReadonly: false, orderIndex: 0, width: 180, isVisible: true, createdAt: '', updatedAt: '',
};

it.each(['text', 'long_text'] as const)('grows the %s editor with its draft instead of collapsing to one row', (type) => {
  const draft = 'First line\nSecond line\nThird line';
  render(<CellEditor
    column={{ ...column, type }} draftValue={draft} onDraftChange={vi.fn()} onCommitEdit={vi.fn()} onCancelEdit={vi.fn()}
    minRowHeight={32} fixedRowHeight={null}
  />);

  const editor = screen.getByRole('textbox', { name: 'Description' });
  expect(editor.tagName).toBe('TEXTAREA');
  expect(editor).toHaveValue(draft);
  const mirror = editor.parentElement?.querySelector('[aria-hidden="true"]');
  expect(mirror).not.toBeNull();
  expect(mirror?.textContent).toBe(draft);
  expect(mirror).toHaveClass('invisible', 'whitespace-pre-wrap', 'break-words');
  expect(editor).toHaveClass('absolute', 'inset-0', 'h-full', 'w-full');
});

it.each(['text', 'long_text'] as const)('uses the same multiline editing keys for %s', (type) => {
  const onCommitEdit = vi.fn();
  const onCancelEdit = vi.fn();
  const onDraftChange = vi.fn();
  render(<CellEditor
    column={{ ...column, type }} draftValue={'First\nSecond'} onDraftChange={onDraftChange}
    onCommitEdit={onCommitEdit} onCancelEdit={onCancelEdit} minRowHeight={32} fixedRowHeight={64}
  />);

  const editor = screen.getByRole('textbox', { name: 'Description' });
  expect(editor).toHaveFocus();
  fireEvent.change(editor, { target: { value: 'First\nSecond\nThird' } });
  expect(onDraftChange).toHaveBeenCalledWith('First\nSecond\nThird');
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(onCommitEdit).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true });
  expect(onCommitEdit).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true, isComposing: true });
  expect(onCommitEdit).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(onCancelEdit).toHaveBeenCalledTimes(1);
  fireEvent.blur(editor);
  expect(onCommitEdit).toHaveBeenCalledTimes(2);
});
