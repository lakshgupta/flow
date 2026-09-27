import { beforeEach, describe, expect, it, vi } from "vitest";

const { exportToSvg } = vi.hoisted(() => ({ exportToSvg: vi.fn() }));

vi.mock("@excalidraw/excalidraw", () => ({ exportToSvg }));

import { renderExcalidrawScene } from "./excalidraw-render";

const SCENE = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "flow",
  elements: [{ id: "rect1", type: "rectangle" }],
  appState: { viewBackgroundColor: "#eeeeee" },
  files: {},
  flowTitle: "  My sketch  ",
});

beforeEach(() => {
  exportToSvg.mockReset();
});

describe("renderExcalidrawScene", () => {
  it("returns null for corrupt JSON without invoking the exporter", async () => {
    await expect(renderExcalidrawScene("{not json")).resolves.toBeNull();
    expect(exportToSvg).not.toHaveBeenCalled();
  });

  it("returns null for a scene with no elements", async () => {
    const empty = JSON.stringify({ elements: [], flowTitle: "Empty" });
    await expect(renderExcalidrawScene(empty)).resolves.toBeNull();
    expect(exportToSvg).not.toHaveBeenCalled();
  });

  it("serializes the exported svg and trims the title", async () => {
    exportToSvg.mockResolvedValue({ outerHTML: '<svg data-test="scene"></svg>' });

    await expect(renderExcalidrawScene(SCENE)).resolves.toEqual({
      svg: '<svg data-test="scene"></svg>',
      title: "My sketch",
    });

    expect(exportToSvg).toHaveBeenCalledTimes(1);
    expect(exportToSvg).toHaveBeenCalledWith(
      expect.objectContaining({
        appState: expect.objectContaining({
          exportBackground: true,
          viewBackgroundColor: "#ffffff",
        }),
      }),
    );
  });

  it("returns null when the exporter rejects", async () => {
    exportToSvg.mockRejectedValue(new Error("boom"));
    await expect(renderExcalidrawScene(SCENE)).resolves.toBeNull();
  });

  it("returns an empty title when the scene has no flowTitle", async () => {
    exportToSvg.mockResolvedValue({ outerHTML: "<svg></svg>" });
    const noTitle = JSON.stringify({ elements: [{ id: "a" }] });
    await expect(renderExcalidrawScene(noTitle)).resolves.toEqual({ svg: "<svg></svg>", title: "" });
  });
});
