import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom';
import { useChatState } from '@/features/ai-chat/components/AIChatPanel/hooks/useChatState';
import { useChatDeepLink } from '@/features/ai-chat/components/AIChatPanel/hooks/useChatDeepLink';
import { useResizeHandlers } from '@/features/ai-chat/components/AIChatPanel/hooks/useResizeHandlers';
import { useSidebarLayoutUrl } from '@/shared/hooks/useSidebarLayoutUrl';

function Fixture() {
  const location = useLocation();
  const navigate = useNavigate();
  const fillContainer = new URLSearchParams(location.search).has('embed');
  const [isOpen, setIsOpen] = useState(false);
  const [loads, setLoads] = useState(0);
  const [isResizingLayout, setIsResizingLayout] = useState(false);
  const layout = useSidebarLayoutUrl(isResizingLayout);
  const { state, actions } = useChatState({ fillContainer });
  useEffect(() => {
    window.dispatchEvent(new Event('app:layout-changed'));
  }, [layout.sidebarWidth, layout.isSidebarLocked, state.isMobile]);
  const openChat = useCallback(() => setIsOpen(true), []);
  const selectConversation = useCallback(async (id: number) => {
    setLoads(n => n + 1);
    if (id === 999) throw new Error('Access denied');
    return { title: `Chat ${id}` };
  }, []);
  useChatDeepLink(openChat, selectConversation, actions.setUserConversationId, actions, {
    isOpen, conversationId: state.userConversationId, panelWidth: state.panelWidth,
    isGlued: state.isGlued, isResizingWidth: state.isResizingWidth, disabled: fillContainer,
  });
  const resize = useResizeHandlers({ ...state, ...actions, isOpen });
  return <main>
    <h1>Chat URL fixture</h1>
    <button onClick={openChat}>Open</button>
    <button onClick={() => setIsOpen(false)}>Close</button>
    <button onClick={() => { setIsOpen(true); actions.setUserConversationId(201); }}>Chat A</button>
    <button onClick={() => { setIsOpen(true); actions.setUserConversationId(202); }}>Chat B</button>
    <button onClick={() => actions.setUserConversationId(null)}>New chat</button>
    <button onClick={() => navigate(`${location.pathname}?view=next#anchor`)}>Navigate</button>
    <button onClick={resize.cycleWidth}>Cycle width</button>
    <button onClick={() => layout.setIsSidebarLocked(value => !value)}>Toggle layout</button>
    <label>Layout width<input type="range" min={230} max={400} value={layout.sidebarWidth}
      onPointerDown={() => setIsResizingLayout(true)} onPointerUp={() => setIsResizingLayout(false)}
      onChange={event => layout.setSidebarWidth(Number(event.target.value))} /></label>
    <output aria-label="Layout mode">{layout.isSidebarLocked ? 'shown' : 'hidden'}</output>
    {!fillContainer && <aside data-app-sidebar style={{
      position: !state.isMobile && layout.isSidebarLocked ? 'relative' : 'absolute',
      width: layout.sidebarWidth, display: state.isMobile || !layout.isSidebarLocked ? 'none' : 'block',
    }}>Sidebar</aside>}
    <output aria-label="Open">{String(isOpen)}</output>
    <output aria-label="Chat">{state.userConversationId ?? 'none'}</output>
    <output aria-label="Width">{state.panelWidth}</output>
    <output aria-label="Glued">{String(state.isGlued)}</output>
    <output aria-label="Loads">{loads}</output>
    <output aria-label="Error">{state.localError}</output>
    {isOpen && <div style={{ width: state.isMobile ? '100%' : state.panelWidth, maxWidth: '100%' }}>
      <button onMouseDown={resize.handleWidthResizeStart} onKeyDown={resize.handleWidthResizeKeyDown}>Resize</button>
      <textarea aria-label="Draft" value={state.inputValue} onChange={event => actions.setInputValue(event.target.value)} />
    </div>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<BrowserRouter><Fixture /></BrowserRouter>);
