// Run `fn` over `items` with at most `limit` in flight; results keep the input order. Used by the board server's
// background refreshers so one big batch of file reads or git calls never blocks the event loop or floods the PC.
export async function mapLimit (items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  const lane = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i) } }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  return out
}
