import { useEffect, useLayoutEffect, useState } from 'react';
import { readSidebarDefault } from './useSidebarDefault';

function readWidth(raw: string | null): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const width = Number(raw);
  return Number.isSafeInteger(width) ? Math.min(400, Math.max(230, width)) : null;
}

/** Share desktop sidebar preferences without persisting transient hover/mobile menus. */
export function useSidebarLayoutUrl(isResizing: boolean) {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === 'undefined') return 256;
    return readWidth(new URLSearchParams(window.location.search).get('layoutWidth'))
      ?? readWidth(window.localStorage.getItem('sidebar-width')) ?? 256;
  });
  const [isSidebarLocked, setIsSidebarLocked] = useState(() => {
    if (typeof window === 'undefined') return true;
    const mode = new URLSearchParams(window.location.search).get('layout');
    return mode === 'shown' || (mode !== 'hidden' && readSidebarDefault() === 'show');
  });

  useLayoutEffect(() => {
    const restore = () => {
      const query = new URLSearchParams(window.location.search);
      const width = readWidth(query.get('layoutWidth'));
      const mode = query.get('layout');
      const locked = mode === 'shown' ? true : mode === 'hidden' ? false : null;
      if (width !== null) setSidebarWidth(width);
      if (locked !== null) setIsSidebarLocked(locked);
    };
    // Subscribe before the parent router's layout effect: its popstate render
    // must not write stale preferences over the destination URL.
    window.addEventListener('popstate', restore, true);
    return () => window.removeEventListener('popstate', restore, true);
  }, []);

  // Merge against the live URL: chat and router navigation also update it.
  // Replace only after a drag so resizing does not fill the Back history.
  const href = typeof window === 'undefined' ? '' : window.location.href;
  useEffect(() => {
    if (isResizing) return;
    const url = new URL(window.location.href);
    url.searchParams.set('layoutWidth', String(sidebarWidth));
    url.searchParams.set('layout', isSidebarLocked ? 'shown' : 'hidden');
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, [href, sidebarWidth, isSidebarLocked, isResizing]);

  return { sidebarWidth, setSidebarWidth, isSidebarLocked, setIsSidebarLocked };
}
