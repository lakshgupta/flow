import { describe, expect, it } from "vitest";

import {
  buildDateEntryMarkdown,
  dateEntriesIn,
  datesWithEntries,
  findAllDateMentions,
  parseDateEntries,
  toISODateString,
} from "./dateEntries";

describe("dateEntries", () => {
  it("formats dates as YYYY-MM-DD", () => {
    expect(toISODateString(new Date(2026, 3, 19))).toBe("2026-04-19");
  });

  it("parses dated markdown sections into entries", () => {
    expect(parseDateEntries("# Notes\n\n## 2026-04-19\nFirst\n\n## 2026-04-20\nSecond\n")).toEqual([
      { date: "2026-04-19", content: "First" },
      { date: "2026-04-20", content: "Second" },
    ]);
  });

  it("builds an explicit entry link with its time", () => {
    expect(buildDateEntryMarkdown("2026-04-19", "09:30")).toBe(
      "[2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)",
    );
    expect(buildDateEntryMarkdown("2026-04-19")).toBe(
      "[2026-04-19](#flow-date?date=2026-04-19&entry=1)",
    );
  });

  it("reads entries back out of a body", () => {
    const body =
      "Team sync [2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)\n";
    expect(dateEntriesIn(body)).toEqual([{ date: "2026-04-19", time: "09:30" }]);
    expect(Array.from(datesWithEntries(body))).toEqual(["2026-04-19"]);
  });

  it("ignores a date that only appears in prose or in a heading", () => {
    const body = "# Notes\n\n## 2026-04-19\nPlanned work on 2026-04-19 for 2026-04-20.\n";
    expect(dateEntriesIn(body)).toEqual([]);
    expect(datesWithEntries(body).size).toBe(0);
    expect(findAllDateMentions(body, "2026-04-19")).toEqual([]);
  });

  it("finds only the blocks that carry an explicit entry for the date", () => {
    const body = [
      "Planned work on 2026-04-19",
      "",
      "Standup [2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)",
      "",
      "Other [2026-04-20](#flow-date?date=2026-04-20&entry=1)",
    ].join("\n");

    expect(findAllDateMentions(body, "2026-04-19")).toEqual([
      "Standup [2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)",
    ]);
    expect(findAllDateMentions(body, "2026-04-20")).toEqual([
      "Other [2026-04-20](#flow-date?date=2026-04-20&entry=1)",
    ]);
  });
});
