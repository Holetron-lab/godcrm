import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { useTabSync } from '@/shared/hooks/useTabSync';
import { useTabsStore } from '@/shared/stores/tabsStore';
import { DesktopTabBar } from './DesktopTabBar';

vi.mock('@/shared/types/electron.types', () => ({ isDesktopApp: () => true }));
vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ language: 'en' }) }));

function App() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useTabSync();
  return <>
    <output>{pathname}</output>
    <button onClick={() => navigate('/b')}>Next</button>
    <button onClick={() => navigate(-1)}>Back</button>
    <DesktopTabBar />
  </>;
}

afterEach(() => {
  cleanup();
  useTabsStore.setState({ tabs: [], activeTabId: null });
});

it.each([
  ['Back', '/a', ['/a', '/b']],
  ['Close others', '/a', ['/a']],
  ['Close all', '/', ['/']],
  ['Close all with edits', '/a', ['/a']],
] as const)('keeps the active tab and route together on %s', (action, path, paths) => {
  render(<MemoryRouter initialEntries={['/a']}><App /></MemoryRouter>);
  fireEvent.click(screen.getByText('Next'));
  if (action === 'Back') {
    fireEvent.click(screen.getByText(action));
  } else {
    if (action === 'Close all with edits') {
      const state = useTabsStore.getState();
      act(() => state.setTabDirty(state.tabs[0].id, true));
    }
    fireEvent.contextMenu(screen.getByText('a'));
    fireEvent.click(screen.getByText(action === 'Close others' ? action : 'Close all'));
  }
  const state = useTabsStore.getState();
  expect(screen.getByRole('status').textContent).toBe(path);
  expect(state.tabs.find(t => t.id === state.activeTabId)?.path).toBe(path);
  expect(state.tabs.map(t => t.path)).toEqual(paths);
});
