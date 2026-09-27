/**
 * Zoom/pan dialog for rendered diagram SVGs.
 *
 * Both the Excalidraw block and the Mermaid block show an inline SVG preview
 * and enlarge it here. The transform lives on the dialog stage, so zooming and
 * panning are scoped to the dialog and never affect the document or any other
 * block.
 */

import {
  fitPreviewTransform,
  panPreview,
  zoomPreviewAroundPoint,
  type PreviewTransform,
} from "./previewZoom";

export type DiagramLightboxOptions = {
  /** Accessible name for the dialog. */
  label?: string;
};

/** Wheel-step normalization mirrored from the canvas zoom helper. */
function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  const step = deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002;
  return Math.pow(2, -deltaY * step);
}

/**
 * Open `sourceSvg` in a modal that fits it to the viewport and supports zoom
 * in/out, reset, wheel zoom around the cursor, and drag-to-pan. Escape and a
 * backdrop click close it; the dialog is cloned, so the inline preview is left
 * untouched.
 */
export function openDiagramLightbox(
  sourceSvg: Element,
  options: DiagramLightboxOptions = {},
): void {
  if (typeof document === "undefined") return;

  const dialog = document.createElement("div");
  dialog.classList.add("flow-diagram-lightbox");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", options.label ?? "Diagram preview");

  const panel = document.createElement("div");
  panel.classList.add("flow-diagram-lightbox-panel");

  const toolbar = document.createElement("div");
  toolbar.classList.add("flow-diagram-lightbox-toolbar");

  const viewport = document.createElement("div");
  viewport.classList.add("flow-diagram-lightbox-viewport");

  const stage = document.createElement("div");
  stage.classList.add("flow-diagram-lightbox-stage");

  let transform: PreviewTransform = { scale: 1, x: 0, y: 0 };
  const apply = () => {
    stage.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`;
  };

  const svg = sourceSvg.cloneNode(true) as SVGSVGElement;
  stage.appendChild(svg);
  viewport.appendChild(stage);

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown);
    dialog.remove();
  };
  let closed = false;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") close();
  };

  const zoomAtCenter = (factor: number) => {
    const center = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 };
    const next = zoomPreviewAroundPoint(transform, factor, center);
    if (next === transform) return;
    transform = next;
    apply();
  };

  const fitTransform = (): PreviewTransform => {
    const rect = svg.getBoundingClientRect();
    return fitPreviewTransform(
      { width: rect.width, height: rect.height },
      { width: viewport.clientWidth, height: viewport.clientHeight },
    );
  };

  const mkButton = (label: string, onClick: () => void): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.classList.add("flow-diagram-lightbox-button");
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  };

  toolbar.appendChild(mkButton("Zoom out", () => zoomAtCenter(0.8)));
  toolbar.appendChild(mkButton("Zoom in", () => zoomAtCenter(1.25)));
  toolbar.appendChild(
    mkButton("Reset", () => {
      transform = fitTransform();
      apply();
    }),
  );
  toolbar.appendChild(mkButton("Close", close));

  panel.appendChild(toolbar);
  panel.appendChild(viewport);
  dialog.appendChild(panel);
  document.body.appendChild(dialog);

  // Fit only once the SVG is in the document; before that the viewport may
  // measure zero and the fallback would leave the drawing uncentred.
  transform = fitTransform();
  apply();

  document.addEventListener("keydown", onKeyDown);

  // Clicking the dim backdrop closes; clicks on the panel do not.
  dialog.addEventListener("pointerdown", (event) => {
    if (event.target === dialog) close();
  });

  // Wheel zoom is scoped to the dialog viewport: preventDefault keeps the
  // document from scrolling while the pointer is over the drawing.
  viewport.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const next = zoomPreviewAroundPoint(
        transform,
        wheelZoomFactor(event.deltaY, event.deltaMode),
        point,
      );
      if (next === transform) return;
      transform = next;
      apply();
    },
    { passive: false },
  );

  // Drag to pan, using pointer capture so the gesture survives leaving the
  // viewport bounds.
  let dragging = false;
  let last = { x: 0, y: 0 };
  viewport.addEventListener("pointerdown", (event) => {
    dragging = true;
    last = { x: event.clientX, y: event.clientY };
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add("flow-diagram-lightbox-viewport--panning");
  });
  viewport.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    transform = panPreview(transform, event.clientX - last.x, event.clientY - last.y);
    last = { x: event.clientX, y: event.clientY };
    apply();
  });
  const endDrag = (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    if (viewport.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
    viewport.classList.remove("flow-diagram-lightbox-viewport--panning");
  };
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
}
