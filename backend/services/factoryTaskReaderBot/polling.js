export async function pollOnce({ telegram, store, service, signal }) {
  const offset = await store.getOffset();
  const updates = await telegram.getUpdates(signal ? { offset, signal } : { offset });
  for (const update of [...updates].sort((left, right) => left.update_id - right.update_id)) {
    if (signal?.aborted) break;
    await service.handleUpdate(update);
    await store.setOffset(update.update_id + 1);
  }
}
