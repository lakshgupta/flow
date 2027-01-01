import path from "node:path";

import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // @traptitech/markdown-it-katex (CJS) requires the CJS KaTeX build while
      // MathBlock imports the ESM build. Point both at the ESM file so only
      // one copy of KaTeX is bundled.
      katex: path.resolve(__dirname, "node_modules/katex/dist/katex.mjs"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    exclude: ["**/node_modules/**", "**/tests/**"],
    // Limit concurrency to avoid freezing low-memory machines (41 test files x jsdom + mermaid/excalidraw is heavy).
    // Forks isolate memory better than threads for jsdom; cap parallel files to 2 and run tests sequentially within a file.
    pool: "forks",
    forks: {
      singleFork: false,
      maxForks: 2,
      minForks: 1,
    },
    maxConcurrency: 2,
    sequence: {
      concurrent: false,
    },
    testTimeout: 15000,
    hookTimeout: 15000,
  },
  build: {
    outDir: "../internal/httpapi/static",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Function form is required by Vite 8 (Rolldown); the object form
        // that Rollup accepted is rejected there.
        manualChunks(id) {
          if (id.includes("@xyflow/react")) {
            return "vendor-xyflow";
          }
          // The block editor and its tools are the largest eager dependency.
          // Isolating them keeps the app entry chunk small and lets the
          // vendor bundle stay cached across app releases.
          if (id.includes("node_modules/@editorjs/") || id.includes("node_modules/editorjs-undo/")) {
            return "vendor-editor";
          }
          // Markdown parsing/rendering (unified + remark + markdown-it) is
          // pulled in by the export and preview paths as well as the editor.
          // KaTeX is imported both by MathBlock (app chunk) and by
          // @traptitech/markdown-it-katex (markdown chunk); without a fixed
          // home the bundler emits a copy into each chunk.
          if (id.includes("node_modules/katex/")) {
            return "vendor-markdown";
          }
          if (
            id.includes("node_modules/markdown-it") ||
            id.includes("node_modules/unified/") ||
            id.includes("node_modules/remark-") ||
            id.includes("node_modules/micromark") ||
            id.includes("node_modules/@traptitech/")
          ) {
            return "vendor-markdown";
          }
          // UI primitives change less often than app code, so they get their
          // own long-lived chunk too.
          if (
            id.includes("node_modules/radix-ui/") ||
            id.includes("node_modules/@radix-ui/") ||
            id.includes("node_modules/lucide-react/") ||
            id.includes("node_modules/class-variance-authority/")
          ) {
            return "vendor-ui";
          }
          // Keep the React CJS interop shims out of the xyflow chunk: when they
          // are hosted there, the eager entry imports its own React runtime
          // through vendor-xyflow, forcing it to stay in the preload list even
          // though the canvas itself loads lazily.
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("node_modules/scheduler/")
          ) {
            return "vendor-react";
          }
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173
  }
});