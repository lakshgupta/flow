import { describe, expect, it } from "vitest";

import { addHorizontalPaddingToMermaidSVG } from "./mermaid-pad";

const ORIGINAL = '<svg id="d" width="100" viewBox="0 0 100 50" style="max-width: 100px;" xmlns="http://www.w3.org/2000/svg"><g/></svg>';

function viewBox(svg: string): [number, number, number, number] {
  const match = svg.match(/viewBox="([^"]+)"/);
  if (match === null) throw new Error("no viewBox");
  const parts = match[1].split(/\s+/).map(Number);
  return [parts[0], parts[1], parts[2], parts[3]];
}

describe("addHorizontalPaddingToMermaidSVG", () => {
  it("splits the padding evenly so the drawing stays centred", () => {
    const padded = addHorizontalPaddingToMermaidSVG(ORIGINAL, 24);
    const [minX, , width] = viewBox(padded);
    // Original content spans [0, 100]; the padded box must be centred on it.
    const leftSlack = 0 - minX;
    const rightSlack = minX + width - 100;
    expect(leftSlack).toBe(12);
    expect(rightSlack).toBe(12);
    expect(leftSlack).toBe(rightSlack);
  });

  it("grows the width attributes by the full padding", () => {
    const padded = addHorizontalPaddingToMermaidSVG(ORIGINAL, 24);
    expect(padded).toContain('width="124"');
    expect(padded).toContain("max-width: 124px");
  });

  it("handles a viewBox with a negative origin", () => {
    const svg = '<svg width="200" viewBox="-50 -10 200 80" style="max-width: 200px;"></svg>';
    const padded = addHorizontalPaddingToMermaidSVG(svg, 20);
    const [minX, , width] = viewBox(padded);
    expect(minX).toBe(-60);
    expect(width).toBe(220);
    expect(-50 - minX).toBe(10); // left slack
    expect(minX + width - (-50 + 200)).toBe(10); // right slack
  });

  it("returns the input unchanged without a viewBox or a numeric width", () => {
    expect(addHorizontalPaddingToMermaidSVG("<svg></svg>")).toBe("<svg></svg>");
    const nonNumeric = '<svg width="100%" viewBox="0 0 100 50" style="max-width: 100px;"></svg>';
    // A percentage width cannot be inflated numerically, so it is left as-is.
    expect(addHorizontalPaddingToMermaidSVG(nonNumeric)).toContain('width="100%"');
  });
});
