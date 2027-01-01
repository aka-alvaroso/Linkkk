/**
 * Counts how many times something is done, for what a request limit can't see:
 * it is counted when it really happens, whatever the answer turns out to be.
 *
 * In memory only (the backend runs as a single process): a restart starts the
 * count again.
 */

const MAX_KEYS = 10000;

const createQuota = ({ windowMs, max }) => {
  // key -> { count, endsAt }
  const used = new Map();

  const current = (key) => {
    const entry = used.get(key);
    return entry && Date.now() < entry.endsAt ? entry : null;
  };

  const add = (key) => {
    const entry = current(key);
    if (entry) return ++entry.count;

    if (used.size >= MAX_KEYS) {
      for (const other of used.keys()) if (!current(other)) used.delete(other);
    }
    used.set(key, { count: 1, endsAt: Date.now() + windowMs });
    return 1;
  };

  const isSpent = (key) => (current(key)?.count ?? 0) >= max;

  return {
    isSpent,
    /** Counts one more, and returns how many there are. */
    add,
    /** Counts one more if there is room. */
    take: (key) => {
      if (isSpent(key)) return false;
      add(key);
      return true;
    },
    reset: () => used.clear(),
  };
};

module.exports = { createQuota };
