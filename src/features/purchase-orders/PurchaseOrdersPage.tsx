import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { Button } from '@/shared/components/ui';
import { showToast } from '@/shared/hooks/useToast';
import { calculatePurchaseOrder, getPurchaseOrderState, savePurchaseOrderSource, updatePurchaseOrderItem, type PurchaseOrderItem } from './api';

export function PurchaseOrdersPage({ spaceId }: { spaceId: number }) {
  const { t, language } = useLanguage();
  const [brandId, setBrandId] = useState(27);
  const [days, setDays] = useState(30);
  const [category, setCategory] = useState('all');
  const [items, setItems] = useState<PurchaseOrderItem[]>([]);
  const [sourceEmail, setSourceEmail] = useState('');
  const [sourcePassword, setSourcePassword] = useState('');
  const [calculating, setCalculating] = useState(false);
  const [savingSource, setSavingSource] = useState(false);
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [pageError, setPageError] = useState('');
  const initialized = useRef(false);
  const timers = useRef(new Map<string, number>());
  const query = useQuery({
    queryKey: ['purchase-orders', spaceId, brandId],
    queryFn: () => getPurchaseOrderState(spaceId, brandId),
    refetchInterval: current => current.state.data?.run?.status === 'calculating' ? 1500 : false,
  });

  useEffect(() => {
    if (!query.data) return;
    if (!initialized.current) {
      initialized.current = true;
      setBrandId(query.data.settings.brand_id);
      setDays(query.data.settings.days);
    }
    setSourceEmail(current => current || query.data?.settings.source_email || '');
    setItems(query.data.items);
  }, [query.data]);
  useEffect(() => () => { timers.current.forEach(timer => window.clearTimeout(timer)); }, []);

  const categories = useMemo(() => [...new Set(items.map(item => item.category || ''))].sort((a, b) => a.localeCompare(b, language)), [items, language]);
  const visibleItems = category === 'all' ? items : items.filter(item => (item.category || '') === category);
  const selectedCount = items.filter(item => (item.order_quantity ?? item.recommended_order) > 0).length;
  const isCalculating = calculating || query.data?.run?.status === 'calculating';

  function replaceItem(updated: PurchaseOrderItem) {
    setItems(current => current.map(item => String(item.id) === String(updated.id) ? updated : item));
  }

  async function savePatch(item: PurchaseOrderItem, patch: { order_quantity?: number | null; done?: boolean }) {
    const key = String(item.id);
    setSavingIds(current => new Set(current).add(key));
    try {
      replaceItem(await updatePurchaseOrderItem(spaceId, item.id, patch));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('purchaseOrders.saveFailed');
      showToast(message, 'error');
      setPageError(message);
      await query.refetch();
    } finally {
      setSavingIds(current => { const next = new Set(current); next.delete(key); return next; });
    }
  }

  function changeQuantity(item: PurchaseOrderItem, raw: string) {
    const value = raw === '' ? null : Number(raw);
    if (value !== null && (!Number.isInteger(value) || value < 0)) return;
    setItems(current => current.map(row => row.id === item.id ? { ...row, order_quantity: value } : row));
    const key = String(item.id);
    const previous = timers.current.get(key);
    if (previous) window.clearTimeout(previous);
    timers.current.set(key, window.setTimeout(() => {
      timers.current.delete(key);
      void savePatch(item, { order_quantity: value });
    }, 400));
  }

  async function startCalculation() {
    setCalculating(true); setPageError('');
    try {
      await calculatePurchaseOrder(spaceId, brandId, days);
      await query.refetch();
    } catch (error) {
      setPageError(error instanceof Error ? error.message : t('purchaseOrders.calculateFailed'));
    } finally { setCalculating(false); }
  }

  async function saveSource(event: React.FormEvent) {
    event.preventDefault(); setSavingSource(true); setPageError('');
    try {
      await savePurchaseOrderSource(spaceId, sourceEmail, sourcePassword);
      setSourcePassword('');
      await query.refetch();
    } catch (error) {
      setPageError(error instanceof Error ? error.message : t('purchaseOrders.sourceFailed'));
    } finally { setSavingSource(false); }
  }

  if (query.isPending) return <p role="status" className="p-4">{t('purchaseOrders.loading')}</p>;
  if (query.isError || !query.data) return <div role="alert" className="p-4"><p>{t('purchaseOrders.loadFailed')}</p><Button className="mt-3" onClick={() => void query.refetch()}>{t('purchaseOrders.retry')}</Button></div>;

  return <section className="h-full overflow-auto p-4 space-y-4" aria-label={t('purchaseOrders.accessibleTitle')}>
    <div className="flex flex-wrap items-end gap-3">
      <div className="mr-auto"><h1 className="text-xl font-semibold">{t('purchaseOrders.title')}</h1><p className="text-sm text-[var(--text-secondary)]">{t('purchaseOrders.description')}</p></div>
      <label className="text-sm">{t('purchaseOrders.brand')}<select aria-label={t('purchaseOrders.brand')} className="ml-2 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2 py-1" value={brandId} onChange={event => { setCategory('all'); setBrandId(Number(event.target.value)); }}><option value={27}>{t('purchaseOrders.holetron')}</option><option value={14}>{t('purchaseOrders.neometal')}</option></select></label>
      <label className="text-sm">{t('purchaseOrders.days')}<input aria-label={t('purchaseOrders.days')} className="ml-2 w-24 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2 py-1" type="number" min={1} max={365} value={days} onChange={event => setDays(Number(event.target.value))} /></label>
      <Button disabled={isCalculating || !query.data.source_configured} onClick={() => void startCalculation()}>{isCalculating ? t('purchaseOrders.calculating') : t('purchaseOrders.calculate')}</Button>
      <a className="inline-flex items-center rounded border border-[var(--border-primary)] px-3 py-2 text-sm" href={`/api/v3/spaces/${spaceId}/purchase-orders/export?brand_id=${brandId}`} download>{t('purchaseOrders.download')}</a>
    </div>

    <details className="rounded border border-[var(--border-primary)] p-3" open={!query.data.source_configured}>
      <summary className="cursor-pointer text-sm font-medium">{query.data.source_configured ? t('purchaseOrders.sourceConnected', { source: query.data.settings.source_email || 'sixtynine.ru' }) : t('purchaseOrders.connectSource')}</summary>
      <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={event => void saveSource(event)}>
        <label className="text-sm">{t('purchaseOrders.sourceEmail')}<input aria-label={t('purchaseOrders.sourceEmail')} className="ml-2 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2 py-1" type="email" required value={sourceEmail} onChange={event => setSourceEmail(event.target.value)} /></label>
        <label className="text-sm">{t('purchaseOrders.sourcePassword')}<input aria-label={t('purchaseOrders.sourcePassword')} className="ml-2 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2 py-1" type="password" required value={sourcePassword} onChange={event => setSourcePassword(event.target.value)} /></label>
        <Button type="submit" disabled={savingSource}>{savingSource ? t('purchaseOrders.savingSource') : t('purchaseOrders.saveSource')}</Button>
      </form>
      <p className="mt-2 text-xs text-[var(--text-secondary)]">{t('purchaseOrders.sourceHint')}</p>
    </details>

    {pageError && <p role="alert" className="text-sm text-red-600">{pageError}</p>}
    {query.data.run?.status === 'error' && <p role="alert" className="text-sm text-red-600">{t('purchaseOrders.calculationError', { message: query.data.run.error_message })}</p>}
    {query.data.run && <p className="text-sm text-[var(--text-secondary)]">{t('purchaseOrders.runSummary', { brand: query.data.run.brand_name, days: query.data.run.days, count: selectedCount })} {query.data.run.failure_count > 0 ? t('purchaseOrders.failureCount', { count: query.data.run.failure_count }) : ''}</p>}
    {query.data.run && query.data.run.failures.length > 0 && <details className="text-sm"><summary>{t('purchaseOrders.loadErrors')}</summary><ul className="mt-2 space-y-1">{query.data.run.failures.map(failure => <li key={`${failure.product_id}-${failure.item_id}`}><a className="underline" href={failure.url} target="_blank" rel="noreferrer">{failure.product_id}/{failure.item_id}</a>: {failure.error}</li>)}</ul></details>}

    <div className="flex items-center gap-3"><label className="text-sm">{t('purchaseOrders.category')}<select aria-label={t('purchaseOrders.category')} className="ml-2 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2 py-1" value={category} onChange={event => setCategory(event.target.value)}><option value="all">{t('purchaseOrders.allCategories')}</option>{categories.map(value => <option key={value} value={value}>{value || t('purchaseOrders.uncategorized')}</option>)}</select></label><span className="text-sm text-[var(--text-secondary)]">{t('purchaseOrders.shownCount', { visible: visibleItems.length, total: items.length })}</span></div>

    <div className="overflow-x-auto rounded border border-[var(--border-primary)]"><table className="w-full min-w-[1100px] border-collapse text-sm"><thead className="bg-[var(--bg-secondary)] text-left"><tr><th className="p-2">{t('common.done')}</th><th className="p-2">{t('purchaseOrders.photo')}</th><th className="p-2">{t('purchaseOrders.product')}</th><th className="p-2">{t('purchaseOrders.category')}</th><th className="p-2">{t('purchaseOrders.stock')}</th><th className="p-2">{t('purchaseOrders.salesForecast')}</th><th className="p-2">{t('purchaseOrders.recommendation')}</th><th className="p-2">{t('purchaseOrders.orderQuantity')}</th><th className="p-2">{t('purchaseOrders.orderReason')}</th></tr></thead><tbody>{visibleItems.map(item => <tr key={item.instance_id} className={`border-t border-[var(--border-primary)] ${item.done ? 'bg-[#FFF2CC]' : ''}`}>
      <td className="p-2"><input aria-label={t('purchaseOrders.doneFor', { articul: item.articul })} type="checkbox" checked={item.done} onChange={event => { setItems(current => current.map(row => row.id === item.id ? { ...row, done: event.target.checked } : row)); void savePatch(item, { done: event.target.checked }); }} /></td>
      <td className="p-2">{item.image_url ? <img className="h-16 w-16 rounded object-contain" src={item.image_url} alt={item.articul} loading="lazy" /> : '—'}</td>
      <td className="p-2"><a className="font-medium underline" href={item.admin_url} target="_blank" rel="noreferrer">{item.articul}</a><div className="text-[var(--text-secondary)]">{item.name}</div><div className="text-xs">{[item.sizes, item.colors].filter(Boolean).join(' · ')}</div></td>
      <td className="p-2">{item.category || t('purchaseOrders.uncategorized')}</td><td className="p-2">{item.in_stock}</td><td className="p-2">{item.qty} / {item.predict}</td><td className="p-2">{item.recommended_order}</td>
      <td className="p-2"><input aria-label={t('purchaseOrders.quantityFor', { articul: item.articul })} className="w-24 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2 py-1" type="number" min={0} step={1} value={item.order_quantity ?? item.recommended_order} onChange={event => changeQuantity(item, event.target.value)} />{savingIds.has(String(item.id)) && <span className="ml-1 text-xs">{t('purchaseOrders.saving')}</span>}</td>
      <td className="max-w-md p-2">{item.order_reason}</td>
    </tr>)}</tbody></table>{!visibleItems.length && <p className="p-6 text-center text-[var(--text-secondary)]">{items.length ? t('purchaseOrders.emptyCategory') : t('purchaseOrders.empty')}</p>}</div>
  </section>;
}
