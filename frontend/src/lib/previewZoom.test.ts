import { describe, expect, it } from "vitest";

import {
  PREVIEW_MAX_ZOOM,
  PREVIEW_MIN_ZOOM,
  clampPreviewZoom,
  fitPreviewTransform,
  panPreview,
  zoomPreviewAroundPoint,
} from "./previewZoom";

describe("clampPreviewZoom", () => {
  it("clamps to the supported range", () => {
    expect(clampPreviewZoom(PREVIEW_MIN_ZOOM / 2)).toBe(PREVIEW_MIN_ZOOM);
    expect(clampPreviewZoom(PREVIEW_MAX_ZOOM * 2)).toBe(PREVIEW_MAX_ZOOM);
    expect(clampPreviewZoom(2)).toBe(2);
  });
});

describe("zoomPreviewAroundPoint", () => {
  it("keeps the point under the cursor pinned", () => {
    const state = { scale: 1, x: 10, y: 20 };
    const point = { x: 100, y: 100 };
    const next = zoomPreviewAroundPoint(state, 2, point);
    expect(next.scale).toBe(2);
    // screen(point) = x + scale * content; it must be unchanged.
    const contentX = (point.x - state.x) / state.scale;
    expect(next.x + next.scale * contentX).toBeCloseTo(point.x);
    const contentY = (point.y - state.y) / state.scale;
    expect(next.y + next.scale * contentY).toBeCloseTo(point.y);
  });

  it("returns the input unchanged at a zoom bound", () => {
    const state = { scale: PREVIEW_MAX_ZOOM, x: 0, y: 0 };
    expect(zoomPreviewAroundPoint(state, 2, { x: 5, y: 5 })).toBe(state);
  });
});

describe("panPreview", () => {
  it("translates without changing the scale", () => {
    expect(panPreview({ scale: 2, x: 1, y: 2 }, 10, -5)).toEqual({ scale: 2, x: 11, y: -3 });
  });
});

describe("fitPreviewTransform", () => {
  it("scales a large image down to fit and centres it", () => {
    const fit = fitPreviewTransform({ width: 1000, height: 500 }, { width: 1048, height: 548 });
    // available 1000x500 -> scale 1.
    expect(fit.scale).toBe(1);
    expect(fit.x).toBeCloseTo(24);
    expect(fit.y).toBeCloseTo(24);
  });

  it("never scales above 1:1 for a small image", () => {
    const fit = fitPreviewTransform({ width: 100, height: 100 }, { width: 1000, height: 1000 });
    expect(fit.scale).toBe(1);
    expect(fit.x).toBeCloseTo(450);
    expect(fit.y).toBeCloseTo(450);
  });

  it("falls back to the origin on a zero-sized measurement", () => {
    expect(fitPreviewTransform({ width: 0, height: 100 }, { width: 500, height: 500 })).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
    expect(fitPreviewTransform({ width: 100, height: 100 }, { width: 0, height: 0 })).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });
});
