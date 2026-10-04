import { describe, expect, it } from "vitest";

import { splitMermaidTitle, withMermaidTitle } from "./mermaid-title";

const SOURCE = "graph TD;\n  A-->B;";

describe("splitMermaidTitle", () => {
  it("reports no title for an empty source", () => {
    expect(splitMermaidTitle("")).toEqual({ title: "", source: "" });
  });

  it("keeps a source with a leading blank line untouched", () => {
    const text = `\n${SOURCE}`;
    expect(splitMermaidTitle(text)).toEqual({ title: "", source: text });
  });

  it("never consumes a diagram start directive as a title", () => {
    expect(splitMermaidTitle(SOURCE)).toEqual({ title: "", source: SOURCE });
    for (const directive of [
      "graph LR",
      "flowchart TD",
      "sequenceDiagram",
      "stateDiagram-v2",
      "pie",
      "C4Context",
      "xychart-beta",
      "wardley-beta",
    ]) {
      const single = `${directive}\n  A-->B;`;
      expect(splitMermaidTitle(single)).toEqual({ title: "", source: single });
    }
  });

  it("splits a committed title from the source", () => {
    expect(splitMermaidTitle(`Retry budget\n${SOURCE}`)).toEqual({
      title: "Retry budget",
      source: SOURCE,
    });
  });

  it("treats a lone non-directive line as a title with no source left", () => {
    expect(splitMermaidTitle("Work in progress")).toEqual({
      title: "Work in progress",
      source: "",
    });
  });

  it("handles CRLF and a trailing newline without leaving a blank first line", () => {
    expect(splitMermaidTitle(`Retry budget\r\n${SOURCE}\r\n`)).toEqual({
      title: "Retry budget",
      source: `${SOURCE}\r\n`,
    });
    expect(splitMermaidTitle("Retry budget\n")).toEqual({ title: "Retry budget", source: "" });
  });
});

describe("withMermaidTitle", () => {
  it("inserts a title line above the source", () => {
    expect(withMermaidTitle(SOURCE, "Retry budget")).toBe(`Retry budget\n${SOURCE}`);
  });

  it("replaces an existing title instead of stacking a second one", () => {
    const once = withMermaidTitle(SOURCE, "First");
    expect(withMermaidTitle(once, "Second")).toBe(`Second\n${SOURCE}`);
  });

  it("is idempotent", () => {
    const once = withMermaidTitle(SOURCE, "Retry budget");
    expect(withMermaidTitle(once, "Retry budget")).toBe(once);
  });

  it("removes the title line and restores the original source byte for byte", () => {
    const titled = withMermaidTitle(SOURCE, "Retry budget");
    expect(withMermaidTitle(titled, "")).toBe(SOURCE);
  });

  it("collapses a multi-line title into a single line", () => {
    expect(withMermaidTitle(SOURCE, "  Retry\n\tbudget  ")).toBe(`Retry budget\n${SOURCE}`);
  });

  it("keeps a title on a diagram with no source yet", () => {
    const titled = withMermaidTitle("", "Sketch");
    expect(titled).toBe("Sketch");
    expect(splitMermaidTitle(titled)).toEqual({ title: "Sketch", source: "" });
  });

  it("treats a cleared title as a removal, not an empty first line", () => {
    expect(withMermaidTitle(SOURCE, "   ")).toBe(SOURCE);
    expect(withMermaidTitle("", "")).toBe("");
  });

  it("never changes what renders, for every source/title pair", () => {
    const sources = [
      "",
      SOURCE,
      `Retry budget\n${SOURCE}`,
      `\n${SOURCE}`,
      "Work in progress",
      `Retry budget\n${SOURCE}\r\n`,
    ];
    for (const source of sources) {
      const body = splitMermaidTitle(source).source;
      for (const title of ["", "Retry budget", "  spaced  out  ", "Multi\nline"]) {
        expect(splitMermaidTitle(withMermaidTitle(source, title)).source).toBe(body);
      }
    }
  });
});
