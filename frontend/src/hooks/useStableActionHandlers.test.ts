import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useStableActionHandlers } from "./useStableActionHandlers";

describe("useStableActionHandlers", () => {
  it("keeps function identities stable across new input objects", () => {
    const first = { onClick: (value: string) => value, label: "a" };
    const { result, rerender } = renderHook(({ handlers }) => useStableActionHandlers(handlers), {
      initialProps: { handlers: first },
    });
    const stable = result.current;

    rerender({ handlers: { onClick: (value: string) => value.toUpperCase(), label: "b" } });

    expect(result.current).toBe(stable);
    expect(result.current.onClick).toBe(stable.onClick);
  });

  it("forwards calls to the newest implementation", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ handlers }) => useStableActionHandlers(handlers), {
      initialProps: { handlers: { onClick: first } },
    });

    result.current.onClick("before");
    rerender({ handlers: { onClick: second } });
    result.current.onClick("after");

    expect(first).toHaveBeenCalledWith("before");
    expect(second).toHaveBeenCalledWith("after");
    expect(first).toHaveBeenCalledTimes(1);
  });
});
