import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, beforeEach } from "vitest";
import { usePinnedGraphs } from "./usePinnedGraphs";

describe("usePinnedGraphs", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("should initialize with empty array if nothing in localStorage", () => {
    const { result } = renderHook(() => usePinnedGraphs());
    expect(result.current.pinnedGraphs).toEqual([]);
    expect(result.current.isGraphPinned("graph1")).toBe(false);
  });

  it("should initialize from the existing pinned-graph storage key", () => {
    window.localStorage.setItem("flow_favorite_graphs", JSON.stringify(["graph1", "graph2"]));
    const { result } = renderHook(() => usePinnedGraphs());
    expect(result.current.pinnedGraphs).toEqual(["graph1", "graph2"]);
    expect(result.current.isGraphPinned("graph1")).toBe(true);
  });

  it("should toggle a graph pin and update localStorage", () => {
    const { result } = renderHook(() => usePinnedGraphs());

    act(() => {
      result.current.toggleGraphPin("graph1");
    });

    expect(result.current.pinnedGraphs).toEqual(["graph1"]);
    expect(result.current.isGraphPinned("graph1")).toBe(true);
    expect(window.localStorage.getItem("flow_favorite_graphs")).toBe(JSON.stringify(["graph1"]));

    act(() => {
      result.current.toggleGraphPin("graph1");
    });

    expect(result.current.pinnedGraphs).toEqual([]);
    expect(result.current.isGraphPinned("graph1")).toBe(false);
    expect(window.localStorage.getItem("flow_favorite_graphs")).toBe(JSON.stringify([]));
  });
});
