import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Music, Play, Upload, X } from 'lucide-react';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { useIsPublicReadOnly } from '@/features/public/PublicViewContext';
import { PublicAttachmentPlaceholder } from '@/features/public/PublicAttachmentPlaceholder';
import { SafeChatImage } from '@/shared/components/SafeChatImage';
import { FilePreviewModal } from '@/features/files/components/FilePreviewModal';
import { filesApi } from '@/features/files/api/filesApi';
import { ImageCell } from './ImageCell';
import { AudioCell } from './AudioCell';
import { parseAttachmentUrls, resolveAttachmentFormula, resolveAttachmentUrl } from './attachmentValue';
import { parseContentValue, safeContentUrl, type ContentItem, type ContentKind } from './contentValue';
import type { ColumnConfig } from '../../types/table.types';

interface ContentCellProps {
  value: unknown;
  config?: ColumnConfig;
  rowData?: Record<string, unknown>;
  rawMode?: boolean;
  readOnly?: boolean;
  tableId?: number;
  rowId?: string;
  columnId?: string;
  onUpdate?: (value: ContentItem[] | null) => void | Promise<void>;
}

export function ContentCell({ value, config, rowData, rawMode, readOnly, tableId, rowId, columnId, onUpdate }: ContentCellProps) {
  const { t } = useLanguage();
  const publicReadOnly = useIsPublicReadOnly();
  const [active, setActive] = useState(0);
  const [preview, setPreview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const mode = config?.content?.mode ?? 'gallery';
  const source = mode === 'audio' ? config?.audio ?? config?.file : config?.file;
  const computed = source?.formula ? resolveAttachmentFormula(source.formula, rowData) : value;
  const items = parseContentValue(computed);
  const editable = !readOnly && !publicReadOnly && !source?.formula && items !== null
    && Number.isSafeInteger(tableId) && Number(tableId) > 0 && Boolean(rowId && columnId && onUpdate);
  const display = config?.image;
  const layout = mode === 'audio' ? 'list' : display?.displayMode ?? 'stack';
  const current = Math.min(active, Math.max(0, (items?.length ?? 0) - 1));
  const size = layout === 'grid' ? Math.max(16, Math.min(64, display?.thumbnailSize ?? 32)) : Math.max(32, Math.min(200, display?.rowHeight ?? 48));
  const offset = Math.max(4, Math.min(32, display?.stackOffset ?? 12));
  const visible = items?.map((_, index) => index).filter(index => layout === 'single' ? index === 0 : layout === 'carousel' ? index === current : layout === 'stack' ? index < (display?.maxImages ?? 5) : true) ?? [];
  const focus = 'rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-500';
  const label = (item: ContentItem) => item.title || item.url.split(/[?#]/)[0].split('/').pop() || (t('columnTypes.content.attachment'));
  const url = (item: ContentItem) => safeContentUrl(resolveAttachmentUrl(item.url, source, rowData));

  async function save(next: ContentItem[]) {
    if (!editable || busy) return;
    setBusy(true); setError('');
    try { await onUpdate?.(next.length ? next : null); }
    catch { setError(t('columnTypes.content.saveError')); }
    finally { setBusy(false); }
  }

  async function upload(files: FileList | null) {
    if (!files?.length || !editable || busy || !items) return;
    if (Array.from(files).some(file => !/^(image|video|audio)\//.test(file.type))) {
      setError(t('columnTypes.content.chooseMedia')); return;
    }
    setBusy(true); setError(''); setProgress(0);
    try {
      const result = await filesApi.upload(Array.from(files), { tableId, rowId, columnId, visibility: 'private', onProgress: setProgress });
      const uploaded = Array.isArray(result) ? result : [result];
      const next = uploaded.map(file => {
        const kind = (file.mimeType || file.mime_type || '').split('/')[0];
        if (kind !== 'image' && kind !== 'audio' && kind !== 'video') throw new Error('Unsupported media');
        return { url: file.url, kind: kind as ContentKind, title: file.originalName || file.original_name || file.name };
      });
      await onUpdate?.([...items, ...next]);
    } catch { setError(t('columnTypes.content.uploadError')); }
    finally { setBusy(false); }
  }

  if (rawMode) return <span className="font-mono text-xs break-all">{value == null || value === '' ? 'NULL' : typeof value === 'string' ? value : JSON.stringify(value)}</span>;
  if (publicReadOnly) return <PublicAttachmentPlaceholder value={value} variant="attachment" />;
  // Legacy content remains readable without inventing MIME or silently converting storage.
  if (items === null) {
    if (mode === 'audio' && typeof computed === 'string' && !/^[{[]/.test(computed.trim())) {
      const audioUrl = source?.formula ? computed : `${resolveAttachmentFormula(source?.prefix ?? '', rowData)}${computed}${resolveAttachmentFormula(source?.suffix ?? '', rowData)}`;
      if (safeContentUrl(audioUrl)) return <AudioCell value={value} config={source} rowData={rowData} />;
    }
    const urls = parseAttachmentUrls(computed);
    return <div className="text-xs"><p>{t('columnTypes.content.legacy')}</p>
      {urls.length ? urls.map((path, index) => {
        const href = safeContentUrl(resolveAttachmentUrl(path, source, rowData));
        return href ? <a key={index} className="block underline break-all" href={href} target="_blank" rel="noopener noreferrer">{path}</a> : <span key={index}>{path}</span>;
      }) : <span>{JSON.stringify(value)}</span>}
    </div>;
  }
  const selected = preview === null ? undefined : items[preview];
  return <div className="group/content min-w-0 max-w-full" aria-busy={busy}
    onDragOver={editable ? event => event.preventDefault() : undefined}
    onDrop={editable ? event => { event.preventDefault(); event.stopPropagation(); void upload(event.dataTransfer.files); } : undefined}>
    {!items.length && <span className="text-[var(--text-tertiary)]">—</span>}
    <div className="flex items-center gap-1">
      {layout === 'carousel' && items.length > 1 && <button type="button" className={focus} aria-label={t('columnTypes.content.previous')} disabled={current === 0} onClick={event => { event.stopPropagation(); setActive(current - 1); }}><ChevronLeft size={16} /></button>}
      <div className={layout === 'stack' ? 'relative' : layout === 'list' ? 'flex min-w-0 flex-col gap-2' : 'flex flex-wrap gap-2'}
        style={layout === 'stack' && items.length ? { width: size + (visible.length - 1) * offset, height: size + (display?.showFilename ? 24 : 0) } : undefined}>
        {visible.map(index => {
          const item = items[index]; const href = url(item);
          const poster = item.poster ? safeContentUrl(resolveAttachmentUrl(item.poster, source, rowData)) : undefined;
          return <div key={`${index}:${item.url}`} className={`group/item min-w-0 ${layout === 'stack' ? 'absolute hover:!z-20 focus-within:!z-20' : 'relative'}`}
            style={layout === 'stack' ? { left: index * offset, zIndex: visible.length - index, width: size } : undefined}>
            {item.kind === 'image' && href ? <ImageCell value={{ url: href }} readOnly config={{ image: { ...display, displayMode: 'single', rowHeight: size, showCount: false, showFilename: false }, file: {} }} />
              : <button type="button" className={`flex items-center gap-2 max-w-full bg-[var(--bg-secondary)] p-1 ${focus}`} disabled={!href} onClick={event => { event.stopPropagation(); setPreview(index); }} aria-label={t('columnTypes.content.play').replace('{name}', label(item))}
                  style={layout === 'list' ? undefined : { width: size, height: size }}>
                  {poster ? <SafeChatImage src={poster} alt="" className="w-8 h-8 object-contain" /> : item.kind === 'audio' ? <Music size={20} /> : <Play size={20} />}
                  {layout === 'list' && <span className="min-w-0 text-left"><span className="block truncate">{label(item)}</span>{item.performer && <span className="block text-xs text-[var(--text-secondary)]">{item.performer}</span>}</span>}
                </button>}
            {(display?.showFilename || (item.kind !== 'image' && layout !== 'list')) && <span className="block truncate text-xs" title={label(item)}>{label(item)}{item.performer ? ` — ${item.performer}` : ''}</span>}
            {!href && <span className="text-xs">{t('columnTypes.content.unavailable')}</span>}
            {editable && <button type="button" className={`absolute top-0 right-0 bg-[var(--bg-primary)] p-1 opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 ${focus}`} disabled={busy}
              aria-label={t('columnTypes.content.remove').replace('{name}', label(item))} onClick={event => { event.stopPropagation(); void save(items.filter((_, i) => i !== index)); }}><X size={14} /></button>}
          </div>;
        })}
      </div>
      {layout === 'carousel' && items.length > 1 && <button type="button" className={focus} aria-label={t('columnTypes.content.next')} disabled={current >= items.length - 1} onClick={event => { event.stopPropagation(); setActive(current + 1); }}><ChevronRight size={16} /></button>}
    </div>
    <div className="flex items-center gap-2 text-xs">
      {display?.showCount !== false && items.length > 0 && <span>{t('columnTypes.content.count')}: {items.length}</span>}
      {editable && <><input ref={input} hidden type="file" accept="image/*,video/*,audio/*" multiple onClick={event => event.stopPropagation()} onChange={event => { void upload(event.target.files); event.target.value = ''; }} />
        <button type="button" className={`flex items-center gap-1 p-1 ${focus}`} disabled={busy} onClick={event => { event.stopPropagation(); input.current?.click(); }}><Upload size={14} />{t('columnTypes.content.add')}</button></>}
      {busy && <span role="status">{t('columnTypes.content.saving')}… {progress}%</span>}
    </div>
    {error && <p role="alert" className="text-xs text-[var(--color-error)]">{error}</p>}
    {selected && url(selected) && <FilePreviewModal isOpen onClose={() => setPreview(null)} fileUrl={url(selected)!} fileName={label(selected)} fileType={selected.kind} />}
  </div>;
}
