import '../../styles/index.css';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
import { ProjectBoundaries } from '@/features/schema-editor/components/layers/ProjectBoundaries';
import type { TableNode } from '@/features/schema-editor/types/schema-editor.types';

// Overlapping tables share one fill; the detached table leaves a clear canvas gap.
const nodes: TableNode[] = [60, 160, 650, 20000].map((x, index) => ({
  id: `table-${index}`, type: 'tableNode', position: { x, y: 80 },
  measured: { width: 120, height: 140 },
  data: { tableId: index + 1, name: 'table', displayName: 'Table', key: 'table', icon: '',
    projectId: 1, projectName: 'Project', projectIcon: '', isExternal: false, columns: [] },
}));

function Canvas({ name }: { name: string }) {
  const flow = useStoreApi();
  useEffect(() => { flow.setState({ width: 900, height: 300 }); }, [flow]);
  return <section aria-label={name}>
    <h2>{name}</h2>
    {[0.25, 0.5, 1, 2].map(zoom => <button key={zoom} type="button"
      onClick={() => flow.setState({ transform: [0, 0, zoom] })}>Zoom {zoom}</button>)}
    <button type="button" onClick={() => flow.setState({ transform: [-19900, 0, 1] })}>Pan far</button>
    <div data-canvas className="relative isolate" style={{ width: 900, height: 300, background: '#101010' }}>
      <ProjectBoundaries nodes={nodes} projectColors={{ 1: '#0088ff' }} />
    </div>
  </section>;
}

createRoot(document.getElementById('root')!).render(<main>
  <h1>Project outline rendering</h1>
  <ReactFlowProvider><Canvas name="First schema" /></ReactFlowProvider>
  <ReactFlowProvider><Canvas name="Second schema" /></ReactFlowProvider>
</main>);
