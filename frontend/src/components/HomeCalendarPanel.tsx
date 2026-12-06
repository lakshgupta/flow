import { useMemo } from "react";
import { ArrowUpRight, CalendarDays } from "lucide-react";

import { Calendar } from "@/components/ui/calendar";
import { ScrollArea } from "@/components/ui/scroll-area";
import { findAllDateMentions, datesWithEntries, toISODateString } from "@/lib/dateEntries";
import type { CalendarDocumentResponse } from "@/types";
import { RenderedMarkdown } from "./RenderedMarkdown";

type HomeCalendarPanelProps = {
  documents: CalendarDocumentResponse[];
  selectedDate: string;
  onDateChange: (date: string) => void;
  onDocumentOpen?: (document: CalendarDocumentResponse) => void;
  error?: string;
};

type CalendarMention = {
  key: string;
  sourceLabel: string;
  block: string;
  document: CalendarDocumentResponse;
};

type CalendarMentionGroup = {
  key: string;
  sourceLabel: string;
  document: CalendarDocumentResponse;
  mentions: CalendarMention[];
};

/* The agenda header already names the day, so show only the time in each
   explicit entry link. Other date links in the same block keep their label. */
function agendaBlock(block: string, selectedDate: string): string {
  return block.replace(/\[([^\]]+)\]\((#[^)]+)\)/g, (match, _label: string, href: string) => {
    if (!href.startsWith("#flow-date?")) return match;
    const params = new URLSearchParams(href.slice("#flow-date?".length).replace(/&amp;/g, "&"));
    if (params.get("date") !== selectedDate) return match;
    const time = (params.get("time") ?? "").trim();
    return `[${time === "" ? "All day" : time}](${href})`;
  });
}

function calendarDocumentLabel(document: CalendarDocumentResponse): string {
  if (document.type === "home") {
    return "Workspace Home";
  }

  if (document.graph.trim() === "") {
    return document.title;
  }

  return `${document.graph} / ${document.title}`;
}

export function HomeCalendarPanel({ documents, selectedDate, onDateChange, onDocumentOpen, error = "" }: HomeCalendarPanelProps) {

  const datesWithContent = useMemo(() => {
    const dateStrs = new Set<string>();
    for (const document of documents) {
      for (const dateStr of datesWithEntries(document.body)) {
        dateStrs.add(dateStr);
      }
    }

    return Array.from(dateStrs).map((s) => {
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, m - 1, d);
    });
  }, [documents]);

  const mentions = useMemo<CalendarMention[]>(() => {
    return documents.flatMap((document) =>
      findAllDateMentions(document.body, selectedDate).map((block, index) => ({
        key: `${document.id}:${index}`,
        sourceLabel: calendarDocumentLabel(document),
        block,
        document,
      })),
    );
  }, [documents, selectedDate]);

  const mentionGroups = useMemo<CalendarMentionGroup[]>(() => {
    const groups = new Map<string, CalendarMentionGroup>();
    for (const mention of mentions) {
      const existing = groups.get(mention.document.id);
      if (existing) {
        existing.mentions.push(mention);
      } else {
        groups.set(mention.document.id, {
          key: mention.document.id,
          sourceLabel: mention.sourceLabel,
          document: mention.document,
          mentions: [mention],
        });
      }
    }
    return Array.from(groups.values());
  }, [mentions]);

  function handleDaySelect(day: Date | undefined) {
    if (!day) return;
    onDateChange(toISODateString(day));
  }

  const selectedDayObj = (() => {
    const [y, m, d] = selectedDate.split("-").map(Number);
    return new Date(y, m - 1, d);
  })();

  const selectedDayLabel = selectedDayObj.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  const entryCountLabel = `${mentions.length} ${mentions.length === 1 ? "entry" : "entries"}`;

  return (
    <div className="home-cal-panel">
      <div className="home-cal-calendar">
        <Calendar
          mode="single"
          selected={selectedDayObj}
          onSelect={handleDaySelect}
          modifiers={{ hasEntry: datesWithContent }}
          modifiersClassNames={{ hasEntry: "rdp-day-has-entry" }}
        />
      </div>
      <section className="home-cal-agenda" aria-label={`Entries for ${selectedDayLabel}`}>
        <header className="home-cal-agenda-header">
          <h3 className="home-cal-date-label">{selectedDayLabel}</h3>
          <span className="home-cal-count" aria-label={entryCountLabel}>{mentions.length}</span>
        </header>
        <ScrollArea className="home-cal-entries">
          {error !== "" ? (
            <p className="home-cal-empty home-cal-error" role="alert">{error}</p>
          ) : mentionGroups.length > 0 ? (
            <div className="home-cal-groups">
              {mentionGroups.map((group) => (
                <section key={group.key} className="home-cal-group">
                  <button
                    type="button"
                    className="home-cal-source home-cal-source-btn"
                    onClick={() => onDocumentOpen?.(group.document)}
                    title={`Open ${group.sourceLabel}`}
                  >
                    <span>{group.sourceLabel}</span>
                    <ArrowUpRight className="home-cal-source-icon" size={12} aria-hidden="true" />
                  </button>
                  <div className="home-cal-group-entries">
                    {group.mentions.map((mention) => (
                      <div key={mention.key} className="home-cal-entry">
                        <RenderedMarkdown
                          className="home-cal-content rich-editor-preview"
                          value={agendaBlock(mention.block, selectedDate)}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="home-cal-empty">
              <CalendarDays size={20} aria-hidden="true" />
              <p>No entries for this day.</p>
              <span>Choose a day with a dot to see its entries.</span>
            </div>
          )}
        </ScrollArea>
      </section>
    </div>
  );
}
