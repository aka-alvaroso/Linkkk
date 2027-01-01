/**
 * Runs `fn` at once and then at most once every `ms`, always ending with the
 * latest call.
 */
export function throttle<Args extends unknown[]>(fn: (...args: Args) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: Args | null = null;
  let last = -Infinity;

  const fire = (args: Args) => {
    last = Date.now();
    fn(...args);
  };

  return {
    run: (...args: Args) => {
      const wait = last + ms - Date.now();
      if (wait <= 0 && !timer) return fire(args);
      pending = args;
      timer ??= setTimeout(() => {
        timer = null;
        if (pending) fire(pending);
        pending = null;
      }, wait);
    },
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
