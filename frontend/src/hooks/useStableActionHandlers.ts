import { useRef } from "react";

import { useLatestRef } from "./useLatestRef";

/**
 * useStableActionHandlers returns an object with the same shape as `latest`
 * whose function properties keep a stable identity for the component's
 * lifetime while always invoking the newest implementation.
 *
 * The canvas re-renders on every pan/zoom frame, which recreates the overlay
 * action object. Memoized cards and rows compare props by identity, so an
 * unstable action object made them re-render on every frame even though their
 * data had not changed. Forwarding through a ref keeps those components idle
 * during pan/zoom without ever calling a stale closure.
 */
export function useStableActionHandlers<T extends object>(latest: T): T {
  const latestRef = useLatestRef(latest);
  const stableRef = useRef<T | null>(null);

  if (stableRef.current === null) {
    const stable = {} as T;
    for (const key of Object.keys(latest) as Array<keyof T & string>) {
      const value = latest[key];
      if (typeof value === "function") {
        (stable as Record<string, unknown>)[key] = (...args: unknown[]) =>
          (latestRef.current[key] as unknown as (...inner: unknown[]) => unknown)(...args);
      } else {
        (stable as Record<string, unknown>)[key] = value;
      }
    }
    stableRef.current = stable;
  }

  return stableRef.current;
}
