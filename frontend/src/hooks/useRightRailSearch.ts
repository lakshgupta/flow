import { useDeferredValue, useEffect, useState } from "react";

import type { SearchResult } from "../types";
import { buildSearchRequestPath, requestJSON } from "../lib/api";
import { toErrorMessage } from "../lib/utils";

// Short pause after typing before one search request goes out:
// `useDeferredValue` itself still changes on each keystroke.
const SEARCH_DEBOUNCE_MS = 180;

export type RightRailSearchState = {
  searchQuery: string;
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  deferredSearchQuery: string;
  hasDeferredSearchFilter: boolean;
  searchResults: SearchResult[];
  setSearchResults: React.Dispatch<React.SetStateAction<SearchResult[]>>;
  searchError: string;
  setSearchError: React.Dispatch<React.SetStateAction<string>>;
};

/**
 * Right-rail workspace search state: the typed query, its deferred value, and
 * the fetch of up to eight results after a short debounce. An empty query
 * clears results and error without a request.
 */
export function useRightRailSearch(): RightRailSearchState {
  const [searchQuery, setSearchQuery] = useState<string>("");
  const deferredSearchQuery = useDeferredValue(searchQuery.trim());
  const hasDeferredSearchFilter = deferredSearchQuery !== "";
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchError, setSearchError] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    async function loadSearch(): Promise<void> {
      if (!hasDeferredSearchFilter) {
        setSearchResults([]);
        setSearchError("");
        return;
      }

      try {
        setSearchError("");
        const response = await requestJSON<SearchResult[]>(buildSearchRequestPath({
          q: deferredSearchQuery,
        }, 8));
        if (!cancelled) {
          setSearchResults(response);
        }
      } catch (loadError) {
        if (!cancelled) {
          setSearchResults([]);
          setSearchError(toErrorMessage(loadError));
        }
      }
    }

    if (hasDeferredSearchFilter) {
      timer = window.setTimeout(() => {
        void loadSearch();
      }, SEARCH_DEBOUNCE_MS);
    } else {
      void loadSearch();
    }

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [deferredSearchQuery, hasDeferredSearchFilter]);

  return {
    searchQuery,
    setSearchQuery,
    deferredSearchQuery,
    hasDeferredSearchFilter,
    searchResults,
    setSearchResults,
    searchError,
    setSearchError,
  };
}
