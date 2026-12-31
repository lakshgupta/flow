// Polyfill window.crypto.subtle in non-secure contexts (e.g. desktop custom scheme wails://)
if (typeof window !== "undefined") {
  if (!window.crypto) {
    (window as any).crypto = {} as any;
  }
  if (!window.crypto.subtle) {
    const mockSubtle = {
      encrypt: () => Promise.resolve(new ArrayBuffer(0)),
      decrypt: () => Promise.resolve(new ArrayBuffer(0)),
      sign: () => Promise.resolve(new ArrayBuffer(0)),
      verify: () => Promise.resolve(new ArrayBuffer(0)),
      digest: () => Promise.resolve(new ArrayBuffer(0)),
      generateKey: () => Promise.resolve({}),
      deriveKey: () => Promise.resolve({}),
      deriveBits: () => Promise.resolve(new ArrayBuffer(0)),
      importKey: () => Promise.resolve({}),
      exportKey: () => Promise.resolve({}),
      wrapKey: () => Promise.resolve(new ArrayBuffer(0)),
      unwrapKey: () => Promise.resolve({}),
    };
    Object.defineProperty(window.crypto, "subtle", {
      value: mockSubtle,
      configurable: true,
      writable: true,
    });
  }
}

import React from "react";
import ReactDOM from "react-dom/client";
// Self-hosted Public Sans Variable (all weights, upright + italic): the quiet UI
// face. Major Mono Display stays the only brand typeface (docs/DESIGN.md), so the
// app makes one font request per axis and no CDN request at all.
import "@fontsource-variable/public-sans/wght.css";
import "@fontsource-variable/public-sans/wght-italic.css";

import { App } from "./App";
import { ThemeProvider } from "./lib/theme";
import { preloadWailsRuntime } from "./lib/wailsBindings";

// The desktop runtime must load before the first drag on the custom Linux
// title strip; it is a no-op in the browser build.
void preloadWailsRuntime();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </React.StrictMode>
);