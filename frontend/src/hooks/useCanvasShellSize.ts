import { useEffect, useState, type RefObject } from "react";

/**
 * useCanvasShellSize reports the canvas shell's content size. The canvas
 * overlays use it to cull cards and edges against the visible viewport, and a
 * ResizeObserver keeps the cull rectangle correct when the panel is resized.
 *
 * A missing ref or a zero-size shell is reported as {0,0}; callers treat that
 * as "not measured yet" and render everything rather than a blank canvas.
 */
export function useCanvasShellSize(
  shellRef: RefObject<HTMLDivElement | null> | undefined,
): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const shell = shellRef?.current ?? null;
    if (shell === null) {
      setSize({ width: 0, height: 0 });
      return;
    }

    const measure = () => setSize({ width: shell.clientWidth, height: shell.clientHeight });
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [shellRef]);

  return size;
}
