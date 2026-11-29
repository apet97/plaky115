export function createProgressReporter(
  send: (progress: number, total: number, message: string) => Promise<void>,
  total: number,
  message: string,
  maxUpdates = 20,
): (progress: number) => Promise<void> {
  const step = Math.max(1, Math.ceil(total / maxUpdates));
  let last = 0;
  let stalled = false;
  return async (progress) => {
    if (stalled || (progress < total && progress - last < step)) return;
    last = progress;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        send(progress, total, message),
        new Promise<void>(resolve => {
          timer = setTimeout(() => { stalled = true; resolve(); }, 2000);
        }),
      ]);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
    }
  };
}
