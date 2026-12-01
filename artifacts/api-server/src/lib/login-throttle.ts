const MAX_FAILURES = 8;
const WINDOW_MS = 15 * 60 * 1000;

const failures = new Map<string, { count: number; resetAt: number }>();

export function loginThrottleRemaining(key: string): number {
  const record = failures.get(key);
  if (!record) {
    return 0;
  }
  if (record.resetAt <= Date.now()) {
    failures.delete(key);
    return 0;
  }
  return record.count >= MAX_FAILURES
    ? Math.ceil((record.resetAt - Date.now()) / 1000)
    : 0;
}

export function recordLoginFailure(key: string): void {
  const current = failures.get(key);
  if (!current || current.resetAt <= Date.now()) {
    failures.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS });
    return;
  }
  current.count += 1;
}

export function clearLoginFailures(key: string): void {
  failures.delete(key);
}
