import React from "react";

import type { TOCItem } from "../lib/tocIndex";

export type { TOCItem };

export interface TableOfContentsProps {
  items: TOCItem[];
  onNavigate: (id: string) => void;
  emptyMessage?: string;
}

function computeDepths(items: TOCItem[]): number[] {
  const stack: number[] = [];
  return items.map((item) => {
    while (stack.length > 0 && stack[stack.length - 1] >= item.level) {
      stack.pop();
    }
    stack.push(item.level);
    return stack.length - 1;
  });
}

export function TableOfContents({ items, onNavigate, emptyMessage = "No headings yet." }: TableOfContentsProps) {
  if (items.length === 0) {
    return <p className="empty-state-inline">{emptyMessage}</p>;
  }

  const depths = computeDepths(items);

  return (
    <nav className="toc-nav">
      <ul className="toc-list">
        {items.map((item, index) => (
          <li
            key={item.id || index}
            className={`toc-item toc-level-${item.level}${item.kind ? ` toc-${item.kind}` : ""}`}
            data-highlight-color={item.kind === "highlight" ? item.highlightColor ?? "amber" : undefined}
            style={{ marginLeft: `${depths[index] * 1}rem` }}
          >
            <button
              type="button"
              className="toc-link"
              title={item.fullText ?? item.text}
              onClick={() => onNavigate(item.id)}
            >
              {item.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
