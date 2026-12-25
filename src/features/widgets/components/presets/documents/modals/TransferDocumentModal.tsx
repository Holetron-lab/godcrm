import { useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Modal } from '@/shared/components/ui/Modal';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';

export type TransferMode = 'move' | 'copy';
interface Destination {
  widget_id: number;
  widget_name: string;
  space_id: number;
  space_name: string;
  project_id: number;
  project_name: string;
}
interface Props {
  widgetId: number;
  documentId: number;
  documentName: string;
  onClose: () => void;
  onSuccess: (mode: TransferMode) => void;
}

export function TransferDocumentModal({ widgetId, documentId, documentName, onClose, onSuccess }: Props) {
  const { t, language } = useLanguage();
  const ru = language === 'ru';
  const id = useId();
  const [mode, setMode] = useState<TransferMode>('move');
  const [space, setSpace] = useState('');
  const [project, setProject] = useState('');
  const [target, setTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const destinations = useQuery({
    queryKey: ['document-transfer-targets', widgetId],
    queryFn: () => apiClient.get<{ data: Destination[] }>(`/documents/transfer-targets?widget_id=${widgetId}`),
    retry: false,
  });
  const targets = (destinations.data?.data ?? []).filter(item => item.widget_id !== widgetId);
  const spaces = [...new Map(targets.map(item => [String(item.space_id), item.space_name])).entries()];
  const projects = [...new Map(targets.filter(item => String(item.space_id) === space).map(item => [String(item.project_id), item.project_name])).entries()];
  const widgets = targets.filter(item => String(item.space_id) === space && String(item.project_id) === project);
  const validTarget = widgets.some(item => String(item.widget_id) === target);
  const close = () => { if (!submitting.current) onClose(); };
  const submit = async () => {
    if (!validTarget || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      await apiClient.post(`/documents/${documentId}/transfer`, {
        data: { widget_id: widgetId, target_widget_id: Number(target), mode },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : ru ? 'Не удалось перенести документ' : 'Document transfer failed');
      submitting.current = false;
      setSaving(false);
      return;
    }
    submitting.current = false;
    onSuccess(mode);
  };
  const selectClass = 'w-full min-h-[44px] rounded-lg border border-[var(--border-primary)] bg-[var(--bg-secondary)] px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary-500)] disabled:opacity-50';
  return <Modal open onOpenChange={open => { if (!open) close(); }} restoreFocus
    title={t('documents.transferTitle')} description={documentName}
    closeLabel={ru ? 'Закрыть' : 'Close'}
    secondaryAction={{ label: ru ? 'Отмена' : 'Cancel', onClick: close, disabled: saving }}
    primaryAction={{ label: saving ? (ru ? 'Выполняется…' : 'Working…') : mode === 'move' ? (ru ? 'Перенести' : 'Move') : (ru ? 'Копировать' : 'Copy'), onClick: submit, disabled: saving || !validTarget || destinations.isFetching || destinations.isError }}>
    <div className="space-y-4" aria-busy={saving}>
      <fieldset disabled={saving} className="space-y-4">
        <legend className="mb-2 text-sm font-medium">{ru ? 'Действие' : 'Action'}</legend>
        <div className="flex gap-4">
          {(['move', 'copy'] as const).map(value => <label key={value} className="flex min-h-[44px] items-center gap-2 text-sm">
            <input type="radio" name={`${id}-mode`} value={value} checked={mode === value} onChange={() => { setMode(value); setError(null); }} />
            {value === 'move' ? (ru ? 'Перенести' : 'Move') : (ru ? 'Копировать' : 'Copy')}
          </label>)}
        </div>
        <p className="text-sm text-[var(--text-secondary)]">{mode === 'move' ? (ru ? 'Документ будет удалён из исходного модуля после успешного переноса.' : 'The document will leave the source module after a successful move.') : (ru ? 'Исходный документ останется в текущем модуле.' : 'The original document will remain in this module.')}</p>
        {destinations.isLoading ? <p role="status">{ru ? 'Загрузка модулей…' : 'Loading modules…'}</p> : destinations.isError ? <div role="alert">
          <p>{ru ? 'Не удалось загрузить доступные модули.' : 'Could not load available modules.'}</p>
          <button type="button" className={selectClass} onClick={() => void destinations.refetch()}>{ru ? 'Повторить' : 'Retry'}</button>
        </div> : targets.length === 0 ? <p role="status">{ru ? 'Нет доступных модулей документов для переноса.' : 'No document modules are available for transfer.'}</p> : <>
          <div><label htmlFor={`${id}-space`} className="block mb-1 text-sm">{ru ? 'Пространство' : 'Space'}</label>
            <select id={`${id}-space`} className={selectClass} value={space} onChange={event => { setSpace(event.target.value); setProject(''); setTarget(''); setError(null); }}>
              <option value="">{ru ? 'Выберите пространство' : 'Select a space'}</option>
              {spaces.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select></div>
          <div><label htmlFor={`${id}-project`} className="block mb-1 text-sm">{ru ? 'Проект' : 'Project'}</label>
            <select id={`${id}-project`} className={selectClass} value={project} disabled={!space} onChange={event => { setProject(event.target.value); setTarget(''); setError(null); }}>
              <option value="">{ru ? 'Выберите проект' : 'Select a project'}</option>
              {projects.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select></div>
          <div><label htmlFor={`${id}-widget`} className="block mb-1 text-sm">{ru ? 'Модуль документов' : 'Documents module'}</label>
            <select id={`${id}-widget`} className={selectClass} value={target} disabled={!project} onChange={event => { setTarget(event.target.value); setError(null); }}>
              <option value="">{ru ? 'Выберите модуль' : 'Select a module'}</option>
              {widgets.map(item => <option key={item.widget_id} value={item.widget_id}>{item.widget_name}</option>)}
            </select></div>
        </>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400 break-words">{error}</p>}
    </div>
  </Modal>;
}
