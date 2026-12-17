/**
 * Vite turns a `?url` import into the built asset's URL. pdf.js needs its worker
 * as a URL, so the reader imports it that way (`PdfReader.ts`).
 */
declare module 'pdfjs-dist/build/pdf.worker.min.mjs?url' {
  const url: string
  export default url
}
