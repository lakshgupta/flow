import { ArrowUp, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { RenderedMarkdown } from "./RenderedMarkdown";
import { HELP_TOPICS } from "../lib/helpContent";

function findScrollParent(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current !== null) {
    if (current.hasAttribute("data-settings-scroll")) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

export function HelpSettingsPanel() {
  const rootRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const [filter, setFilter] = useState("");
  const [activeId, setActiveId] = useState(HELP_TOPICS[0]?.id ?? "");

  const query = filter.trim().toLowerCase();
  const visibleTopics = useMemo(() => {
    if (query === "") {
      return HELP_TOPICS;
    }
    return HELP_TOPICS.filter(
      (topic) =>
        topic.title.toLowerCase().includes(query) ||
        topic.summary.toLowerCase().includes(query),
    );
  }, [query]);

  const visibleIds = useMemo(() => visibleTopics.map((topic) => topic.id), [visibleTopics]);

  useEffect(() => {
    const container = findScrollParent(rootRef.current);
    if (container === null) {
      return;
    }

    const handleScroll = () => {
      const containerTop = container.getBoundingClientRect().top;
      let current = visibleIds[0] ?? "";
      for (const id of visibleIds) {
        const section = sectionRefs.current[id];
        if (section === null || section === undefined) {
          continue;
        }
        if (section.getBoundingClientRect().top - containerTop <= 48) {
          current = id;
        }
      }
      if (current !== "") {
        setActiveId(current);
      }
    };

    handleScroll();
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [visibleIds]);

  useEffect(() => {
    if (visibleIds.length > 0 && !visibleIds.includes(activeId)) {
      setActiveId(visibleIds[0]);
    }
  }, [activeId, visibleIds]);

  const goToTopic = (id: string) => {
    setActiveId(id);
    const section = sectionRefs.current[id];
    if (section === null || section === undefined) {
      return;
    }
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const backToTop = () => {
    const container = findScrollParent(rootRef.current);
    if (container !== null) {
      container.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (visibleIds[0]) {
      setActiveId(visibleIds[0]);
    }
  };

  return (
    <div ref={rootRef} className="flex min-h-0 flex-col gap-4 md:flex-row md:items-start md:gap-6">
      <div className="flex flex-col gap-2 md:sticky md:top-0 md:w-52 md:shrink-0 md:max-h-[calc(100dvh-12rem)]">
        <div className="relative md:hidden">
          <label htmlFor="help-topic-select" className="sr-only">
            Help topic
          </label>
          <select
            id="help-topic-select"
            aria-label="Help topic"
            className="w-full rounded-[var(--radius-sm)] border border-border bg-card px-2.5 py-1.5 text-sm text-foreground"
            value={activeId}
            onChange={(event) => goToTopic(event.target.value)}
          >
            {visibleTopics.map((topic) => (
              <option key={topic.id} value={topic.id}>
                {topic.title}
              </option>
            ))}
          </select>
        </div>
        <div className="relative hidden md:block">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            aria-label="Filter help topics"
            placeholder="Filter topics"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="w-full rounded-[var(--radius-sm)] border border-border bg-card py-1.5 pr-2.5 pl-8 text-sm text-foreground placeholder:text-muted-foreground"
          />
        </div>
        <nav
          aria-label="Help index"
          className="hidden flex-col gap-0.5 overflow-y-auto md:flex"
        >
          {visibleTopics.map((topic) => {
            const isActive = topic.id === activeId;
            return (
              <button
                key={topic.id}
                type="button"
                aria-current={isActive ? "location" : undefined}
                onClick={() => goToTopic(topic.id)}
                className={`rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-sm transition-colors ${
                  isActive
                    ? "bg-accent font-medium text-accent-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {topic.title}
              </button>
            );
          })}
          {visibleTopics.length === 0 ? (
            <p className="px-2.5 py-2 text-xs text-muted-foreground">No matching topics.</p>
          ) : null}
          <button
            type="button"
            onClick={backToTop}
            className="mt-2 inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ArrowUp size={13} aria-hidden="true" />
            Back to top
          </button>
        </nav>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-5">
        {visibleTopics.length === 0 ? (
          <p className="rounded-[var(--radius-md)] border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            No help topics match “{filter.trim()}”.
          </p>
        ) : null}
        {visibleTopics.map((topic) => (
          <section
            key={topic.id}
            id={`help-${topic.id}`}
            data-help-topic={topic.id}
            ref={(element) => {
              sectionRefs.current[topic.id] = element;
            }}
            className="flex scroll-mt-4 flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-card p-4"
          >
            <div className="flex flex-col gap-0.5">
              <h3 className="text-base font-semibold tracking-tight text-foreground">{topic.title}</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">{topic.summary}</p>
            </div>
            <RenderedMarkdown
              className="markdown-body flow-help-markdown"
              ariaLabel={`${topic.title} help`}
              value={topic.body}
            />
          </section>
        ))}
        {visibleTopics.length > 0 ? (
          <div className="flex justify-end md:hidden">
            <button
              type="button"
              onClick={backToTop}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ArrowUp size={13} aria-hidden="true" />
              Back to top
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
