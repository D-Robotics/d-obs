// Wait for an owner to drain, not for an arbitrary retry count. A different
// writer means the queue advanced. Bound both inactivity and total latency.
// No deadline permits eviction. Dead-owner recovery belongs to each store.
export function writerBackoff(now = () => performance.now()) {
  const started = now();
  const limit = started + 30_000;
  let deadline = started + 10_000;
  let owner: string | undefined;
  let ceiling = 8;
  return async (nonce?: string) => {
    const current = now();
    if (current >= limit) return false;
    if (nonce && nonce !== owner) {
      if (owner) deadline = Math.min(limit, current + 10_000);
      owner = nonce;
      ceiling = 8;
    }
    if (current >= deadline) return false;
    const delay = Math.min(deadline - current, ceiling * (1 + Math.random()) / 2);
    await new Promise<void>((done) => setTimeout(done, delay));
    ceiling = Math.min(80, ceiling * 2);
    return now() < deadline;
  };
}
