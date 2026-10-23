// In-process job runner for delayed work (phone-mode intake retries). Jobs
// live in memory only: a restart drops pending jobs, which is fine for the
// demo.

const pending = new Map<string, NodeJS.Timeout>();

// Schedules `run` after `delayMs`. A job with the same key replaces the
// earlier one, so a lead never has two retries queued.
export function scheduleJob(key: string, delayMs: number, run: () => Promise<void>): void {
  cancelJob(key);
  const timer = setTimeout(() => {
    pending.delete(key);
    run().catch((error: unknown) => console.error(`Job ${key} failed`, error));
  }, delayMs);
  timer.unref();
  pending.set(key, timer);
}

export function cancelJob(key: string): void {
  const timer = pending.get(key);
  if (timer) clearTimeout(timer);
  pending.delete(key);
}

export function pendingJobKeys(): string[] {
  return [...pending.keys()];
}
