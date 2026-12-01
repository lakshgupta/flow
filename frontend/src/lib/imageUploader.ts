import type { CreateDocumentPayload, DocumentResponse, HomeResponse, NodeLink } from '../types'
import { appBinding } from './wailsBindings'

/** Minimal uploader contract for editor image tools:
 *  receives the selected file plus a progress callback reporting byte counts,
 *  resolves to the uploaded asset URL. */
export type FlowUploader = (args: {
  file: File
  onProgress: (progress: { loaded: number; total: number }) => void
}) => Promise<string>

const CHUNK_SIZE = 0x8000 // 32 KB — stays under the call stack limit

/**
 * Converts an ArrayBuffer to a base64 string. Uses chunked String.fromCharCode
 * to avoid exceeding the call stack limit on large files. This avoids
 * TextDecoder('latin1') which is not supported in all webview environments
 * (e.g., the Wails desktop app on Linux with WebKitGTK).
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const uint8Array = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < uint8Array.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...uint8Array.subarray(i, i + CHUNK_SIZE))
  }
  return btoa(binary)
}

/**
 * Access the Wails Go binding for the App.UploadFile method. Returns null when
 * the frontend is not running inside the Wails desktop window.
 */
export function getWailsUpload(): ((fileName: string, content: string, documentPath: string) => Promise<string>) | null {
  return appBinding<((fileName: string, content: string, documentPath: string) => Promise<string>)>('UploadFile')
}

/**
 * Access the Wails Go binding for the App.UploadFileFromLocalPath method.
 * Returns null when the frontend is not running inside the Wails desktop
 * window. This method reads a file directly from disk (by file:// URI) instead
 * of accepting pre-read content. It is used for drag-and-drop on Linux where
 * WebKitGTK delivers file URIs via text/uri-list instead of populating
 * dataTransfer.files.
 */
export function getWailsUploadFromPath(): ((localURI: string, documentPath: string) => Promise<string>) | null {
  return appBinding<((localURI: string, documentPath: string) => Promise<string>)>('UploadFileFromLocalPath')
}

export interface WailsGraphFileNoteResponse {
  id: string
  type: string
  graph: string
  title: string
  path: string
  fileName: string
}

export interface WailsDeleteDocumentRequest {
  documentID: string
  force?: boolean
}

export interface WailsDeleteDocumentResult {
  path: string
  strippedReferences?: string[]
}

/**
 * Access the Wails Go binding for the App.DeleteDocument method. Returns null
 * when the frontend is not running inside the Wails desktop window. In the
 * desktop app deletes bypass the HTTP layer and call the Go binding directly,
 * which carries the stripped-referencer paths back to the frontend.
 */
export function getWailsDelete(): ((request: WailsDeleteDocumentRequest) => Promise<WailsDeleteDocumentResult>) | null {
  return appBinding<((request: WailsDeleteDocumentRequest) => Promise<WailsDeleteDocumentResult>)>('DeleteDocument')
}

/**
 * Access the Wails Go binding for the App.CreateDocument method. Returns null
 * when the frontend is not running inside the Wails desktop window. In the
 * desktop app node creation bypasses the HTTP layer and calls the Go binding
 * directly, which returns the full document view-model in the same JSON shape
 * as the HTTP API response.
 */
export function getWailsCreate(): ((request: CreateDocumentPayload) => Promise<DocumentResponse>) | null {
  return appBinding<((request: CreateDocumentPayload) => Promise<DocumentResponse>)>('CreateDocument')
}

/**
 * Mirror of the HTTP update payload keys, used by the App.UpdateDocument Wails
 * binding. All fields are optional; the Go side applies only the ones present.
 */
export type WailsUpdateDocumentPatch = {
  id?: string
  graph?: string
  fileName?: string
  title?: string
  description?: string
  tags?: string[]
  createdAt?: string
  updatedAt?: string
  /**
   * The updatedAt this save is based on. When set, the save is rejected if
   * another writer has updated the document since, so a stale in-memory copy
   * cannot silently revert a newer commit.
   */
  baseUpdatedAt?: string
  body?: string
  status?: string
  links?: NodeLink[]
  name?: string
  env?: Record<string, string>
  run?: string
  color?: string
}

export interface WailsUpdateDocumentRequest {
  documentID: string
  patch: WailsUpdateDocumentPatch
}

/**
 * Access the Wails Go binding for the App.UpdateDocument method. Returns null
 * when the frontend is not running inside the Wails desktop window. Used by
 * rename (and potentially autosave) mutations in the desktop app.
 */
export function getWailsUpdate(): ((request: WailsUpdateDocumentRequest) => Promise<DocumentResponse>) | null {
  return appBinding<((request: WailsUpdateDocumentRequest) => Promise<DocumentResponse>)>('UpdateDocument')
}

export interface WailsMergeDocumentsRequest {
  documentIds: string[]
}

/**
 * Access the Wails Go binding for the App.MergeDocuments method. Returns null
 * when the frontend is not running inside the Wails desktop window. The
 * binding returns the merged document view-model in the same shape as the HTTP
 * merge response.
 */
export function getWailsMerge(): ((request: WailsMergeDocumentsRequest) => Promise<DocumentResponse>) | null {
  return appBinding<((request: WailsMergeDocumentsRequest) => Promise<DocumentResponse>)>('MergeDocuments')
}

export interface WailsRenameGraphRequest {
  currentName: string
  nextName: string
}

export interface WailsRenameGraphResult {
  name: string
}

/**
 * Access the Wails Go binding for the App.RenameGraph method. Returns null
 * when the frontend is not running inside the Wails desktop window.
 */
export function getWailsRenameGraph(): ((request: WailsRenameGraphRequest) => Promise<WailsRenameGraphResult>) | null {
  return appBinding<((request: WailsRenameGraphRequest) => Promise<WailsRenameGraphResult>)>('RenameGraph')
}

export interface WailsUpdateHomeRequest {
  title: string
  description: string
  body: string
  /**
   * The home document's updatedAt at the time this save was based on. When set,
   * the save is rejected if another writer has updated home since.
   */
  baseUpdatedAt?: string
}

/**
 * Access the Wails Go binding for the App.UpdateHome method. Returns null when
 * the frontend is not running inside the Wails desktop window. The binding
 * returns the reloaded home view-model in the same shape as the HTTP
 * update-home response.
 */
export function getWailsUpdateHome(): ((request: WailsUpdateHomeRequest) => Promise<HomeResponse>) | null {
  return appBinding<((request: WailsUpdateHomeRequest) => Promise<HomeResponse>)>('UpdateHome')
}

export interface WailsCreateGraphRequest {
  name: string
}

export interface WailsCreateGraphResult {
  name: string
}

/**
 * Access the Wails Go binding for the App.CreateGraph method. Returns null
 * when the frontend is not running inside the Wails desktop window.
 */
export function getWailsCreateGraph(): ((request: WailsCreateGraphRequest) => Promise<WailsCreateGraphResult>) | null {
  return appBinding<((request: WailsCreateGraphRequest) => Promise<WailsCreateGraphResult>)>('CreateGraph')
}

export interface WailsDeleteGraphRequest {
  name: string
}

export interface WailsDeleteGraphResult {
  deleted: boolean
  name: string
}

/**
 * Access the Wails Go binding for the App.DeleteGraph method. Returns null
 * when the frontend is not running inside the Wails desktop window.
 */
export function getWailsDeleteGraph(): ((request: WailsDeleteGraphRequest) => Promise<WailsDeleteGraphResult>) | null {
  return appBinding<((request: WailsDeleteGraphRequest) => Promise<WailsDeleteGraphResult>)>('DeleteGraph')
}

export interface WailsUpdateGraphColorRequest {
  graphPath: string
  color: string
}

export interface WailsUpdateGraphColorResult {
  name: string
  color?: string
}

/**
 * Access the Wails Go binding for the App.UpdateGraphColor method. Returns
 * null when the frontend is not running inside the Wails desktop window.
 */
export function getWailsUpdateGraphColor(): ((request: WailsUpdateGraphColorRequest) => Promise<WailsUpdateGraphColorResult>) | null {
  return appBinding<((request: WailsUpdateGraphColorRequest) => Promise<WailsUpdateGraphColorResult>)>('UpdateGraphColor')
}

export interface WailsUpdateGraphCanvasDisabledRequest {
  graphPath: string
  disabled: boolean
}

export interface WailsUpdateGraphCanvasDisabledResult {
  name: string
  canvasDisabled: boolean
}

/**
 * Access the Wails Go binding for the App.UpdateGraphCanvasDisabled method.
 * Returns null when the frontend is not running inside the Wails desktop
 * window.
 */
export function getWailsUpdateGraphCanvasDisabled(): ((request: WailsUpdateGraphCanvasDisabledRequest) => Promise<WailsUpdateGraphCanvasDisabledResult>) | null {
  return appBinding<((request: WailsUpdateGraphCanvasDisabledRequest) => Promise<WailsUpdateGraphCanvasDisabledResult>)>('UpdateGraphCanvasDisabled')
}

/**
 * Access the Wails Go binding for the App.CreateGraphFileNoteFromPath method.
 * Returns null when the frontend is not running inside the Wails desktop
 * window. This method reads a file from a local file:// URI, saves it to the
 * graph directory, and creates a note document with the file embedded.
 */
export function getWailsCreateGraphFileNote(): ((localURI: string, graphPath: string) => Promise<WailsGraphFileNoteResponse>) | null {
  return appBinding<((localURI: string, graphPath: string) => Promise<WailsGraphFileNoteResponse>)>('CreateGraphFileNoteFromPath')
}

/**
 * Uploads a file via the Wails Go-JS binding. This bypasses the HTTP layer and
 * calls the Go Backend.UploadFile method directly, which is necessary because
 * the Wails asset server does not properly handle multipart form data POST
 * requests.
 */
function uploadViaWailsBinding(
  file: File,
  documentPath: string | undefined,
  onProgress: (progress: { loaded: number; total: number }) => void,
  wailsUpload: (fileName: string, content: string, documentPath: string) => Promise<string>,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()

    reader.addEventListener('loadend', async () => {
      if (!reader.result || typeof reader.result !== 'object') {
        reject(new Error('Failed to read file'))
        return
      }

      try {
        const arrayBuffer = reader.result as ArrayBuffer
        // Convert to a base64 string because Go's json.Unmarshal expects
        // []byte to be encoded as a base64 JSON string, not a JSON array
        // of numbers. Passing number[] causes a JSON type error on the Go
        // side that silently rejects the Wails binding call.
        const base64 = arrayBufferToBase64(arrayBuffer)
        const url = await wailsUpload(file.name, base64, documentPath ?? '')
        onProgress({ loaded: file.size, total: file.size })
        resolve(url)
      } catch (error) {
        reject(new Error('Wails upload failed', { cause: error }))
      }
    })

    reader.addEventListener('error', () => {
      reject(new Error('Failed to read file'))
    })

    reader.readAsArrayBuffer(file)
  })
}

/**
 * Uploads a file via XHR POST with multipart form data. This is the standard
 * browser-based upload path used when the app is opened in a browser.
 */
function uploadViaXHR(
  file: File,
  documentPath: string | undefined,
  onProgress: (progress: { loaded: number; total: number }) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const formData = new FormData()
    formData.append('file', file)

    const uploadURL = documentPath
      ? `/api/files?documentPath=${encodeURIComponent(documentPath)}`
      : '/api/files'

    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) {
        onProgress({
          loaded: event.loaded,
          total: event.total,
        })
      }
    })

    xhr.addEventListener('load', () => {
      if (xhr.status === 201) {
        try {
          const json = JSON.parse(xhr.responseText) as { url: string }
          resolve(json.url)
        } catch (error) {
          reject(new Error('Failed to parse response', { cause: error }))
        }
      } else {
        let message = `Upload failed with status ${xhr.status}`
        try {
          const json = JSON.parse(xhr.responseText) as { error?: string }
          if (json.error) {
            message = json.error
          }
        } catch {
          // Ignore non-JSON error bodies.
        }
        reject(new Error(message))
      }
    })

    xhr.addEventListener('error', () => {
      reject(new Error('Upload failed'))
    })

    xhr.open('POST', uploadURL, true)
    xhr.send(formData)
  })
}

/**
 * Creates an uploader that posts files to the Flow backend and returns the URL
 * of the uploaded file.
 *
 * In Wails desktop mode, the upload goes through the Go-JS binding (bypassing
 * the HTTP layer which does not support multipart form data through the Wails
 * asset server). In browser mode, a standard XHR POST with FormData is used.
 *
 * When `documentPath` is provided the file is stored alongside the note's
 * Markdown file so images stay co-located with the document that references
 * them. Without it the file lands in data/uploads/ for backward compatibility.
 */
export function createFlowImageUploader(
  getDocumentPath: () => string | undefined,
): FlowUploader {
  return ({ file, onProgress }): Promise<string> => {
    const documentPath = getDocumentPath()
    const wailsUpload = getWailsUpload()

    if (wailsUpload) {
      return uploadViaWailsBinding(file, documentPath, onProgress, wailsUpload)
    }

    return uploadViaXHR(file, documentPath, onProgress)
  }
}
