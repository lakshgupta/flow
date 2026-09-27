/**
 * Shared Excalidraw scene rendering.
 *
 * Both the print/PDF pipeline (`print-diagrams.ts`) and the editor's
 * Excalidraw block preview render a stored scene envelope to inline SVG. They
 * must produce identical output, so the `exportToSvg` call and the lazy
 * `@excalidraw/excalidraw` module promise live here rather than in either
 * caller.
 */

type ExcalidrawModule = typeof import("@excalidraw/excalidraw");

let excalidrawModulePromise: Promise<ExcalidrawModule> | null = null;

/** Lazily import the Excalidraw bundle once per page load. */
export function loadExcalidraw(): Promise<ExcalidrawModule> {
  if (excalidrawModulePromise === null) {
    excalidrawModulePromise = import("@excalidraw/excalidraw");
  }
  return excalidrawModulePromise;
}

export interface RenderedExcalidrawScene {
  /** Serialized `<svg>` markup for the scene. */
  svg: string;
  /** Committed `flowTitle`, or an empty string when the scene has none. */
  title: string;
}

/**
 * Render a stored excalidraw envelope to inline SVG.
 *
 * Returns `null` for corrupt JSON, scenes with no elements, or any export
 * failure — callers fall back to a text summary rather than showing a broken
 * frame. The envelope is intentionally loose JSON, so it is validated and cast
 * at this boundary.
 */
export async function renderExcalidrawScene(
  sceneText: string,
): Promise<RenderedExcalidrawScene | null> {
  try {
    const data = JSON.parse(sceneText) as Record<string, unknown>;
    if (!Array.isArray(data.elements) || data.elements.length === 0) return null;

    const appState =
      typeof data.appState === "object" && data.appState !== null
        ? (data.appState as Record<string, unknown>)
        : {};
    const files =
      typeof data.files === "object" && data.files !== null ? (data.files as never) : {};

    const mod = await loadExcalidraw();
    const svg = await mod.exportToSvg({
      elements: data.elements as never,
      appState: {
        ...appState,
        exportBackground: true,
        viewBackgroundColor: "#ffffff",
      } as never,
      files,
    });

    return {
      svg: svg.outerHTML,
      title: typeof data.flowTitle === "string" ? data.flowTitle.trim() : "",
    };
  } catch {
    return null;
  }
}
