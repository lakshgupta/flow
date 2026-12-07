import { useState, useCallback } from "react";

/**
 * Pinned graphs, like pinned blocks, keep their entry near the top of the
 * sidebar. The storage key keeps its historical spelling so graphs pinned
 * before the Favorites → Pinned rename stay pinned.
 */
const PINNED_GRAPHS_KEY = "flow_favorite_graphs";

export function usePinnedGraphs() {
  const [pinnedGraphs, setPinnedGraphs] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const item = window.localStorage.getItem(PINNED_GRAPHS_KEY);
      return item ? JSON.parse(item) : [];
    } catch (error) {
      console.warn("Error reading pinned graphs from localStorage", error);
      return [];
    }
  });

  const toggleGraphPin = useCallback((id: string) => {
    setPinnedGraphs((prev) => {
      const next = prev.includes(id)
        ? prev.filter((graph) => graph !== id)
        : [...prev, id];

      try {
        window.localStorage.setItem(PINNED_GRAPHS_KEY, JSON.stringify(next));
      } catch (error) {
        console.warn("Error saving pinned graphs to localStorage", error);
      }
      return next;
    });
  }, []);

  const isGraphPinned = useCallback((id: string) => {
    return pinnedGraphs.includes(id);
  }, [pinnedGraphs]);

  return { pinnedGraphs, toggleGraphPin, isGraphPinned };
}
