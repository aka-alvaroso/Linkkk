'use client';

import { useEffect } from 'react';
import type { AccessEvent } from '@/app/types/realtime';
import { throttle } from '@/app/utils/throttle';

// Dispatched on `window` by RealtimeProvider whenever the backend's SSE
// stream reports a new access, so any mounted component can react without
// its own EventSource connection.
export const LINK_ACCESS_EVENT = 'linkkk:access';

export function dispatchLinkAccessEvent(detail: AccessEvent) {
  window.dispatchEvent(new CustomEvent<AccessEvent>(LINK_ACCESS_EVENT, { detail }));
}

// Everyone who listens asks the server again, and a link can get many visits a second
const REFRESH_EVERY_MS = 10_000;

// Runs `onAccess` whenever a realtime access event arrives for `shortUrl`,
// at most once every REFRESH_EVERY_MS.
// Pass `undefined` to skip subscribing (e.g. while a drawer is closed).
export function useLinkAccessEvent(shortUrl: string | undefined, onAccess: (event: AccessEvent) => void) {
  useEffect(() => {
    if (!shortUrl) return;
    const refresh = throttle(onAccess, REFRESH_EVERY_MS);

    const handler = (event: Event) => {
      const detail = (event as CustomEvent<AccessEvent>).detail;
      if (detail?.shortUrl === shortUrl) {
        refresh.run(detail);
      }
    };

    window.addEventListener(LINK_ACCESS_EVENT, handler);
    return () => {
      refresh.cancel();
      window.removeEventListener(LINK_ACCESS_EVENT, handler);
    };
  }, [shortUrl, onAccess]);
}
