/**
 * Wails v3 desktop bindings.
 *
 * Wails v2 exposed bound Go methods as the global `window.go.<package>.<Type>`.
 * Wails v3 removed that global: the desktop window serves a JS runtime at
 * `/wails/runtime.js`, and bound service methods are called by their fully
 * qualified Go name through `Call.ByName`.
 *
 * The runtime is imported lazily and only when the page is hosted by a Wails
 * webview, so browser builds never request it. Every accessor returns null
 * outside the desktop window, which keeps the existing "fall back to HTTP"
 * behavior at each call site.
 */

/** Fully qualified name prefix for methods bound on internal/desktop.App. */
const APP_BINDING_PREFIX = 'github.com/lex/flow/internal/desktop.App.'

/** Runtime module served by the Wails v3 asset server. */
const WAILS_RUNTIME_URL = '/wails/runtime.js'

export type WailsWindow = {
  Minimise: () => Promise<void>
  Maximise: () => Promise<void>
  UnMaximise: () => Promise<void>
  ToggleMaximise: () => Promise<void>
  Close: () => Promise<void>
  IsMaximised: () => Promise<boolean>
}

export type WailsRuntime = {
  Call: { ByName: (methodName: string, ...args: unknown[]) => Promise<unknown> }
  Window?: WailsWindow
}

let runtimeModule: Promise<WailsRuntime | null> | null = null

/**
 * Stand-in runtime installed by tests (and by hosts that supply their own
 * runtime) instead of loading `/wails/runtime.js`.
 */
let runtimeOverride: WailsRuntime | null = null

/** Installs a stand-in Wails runtime. Pass null to restore the default loader. */
export function setWailsRuntime(runtime: WailsRuntime | null): void {
  runtimeOverride = runtime
}

/**
 * Reports whether the page is hosted by a Wails v3 webview window. Linux and
 * macOS serve the app from the `wails://` custom scheme; Windows uses an
 * `http://wails.localhost` origin.
 */
export function isWailsDesktop(): boolean {
  if (typeof window === 'undefined' || !window.location) return false
  return window.location.protocol === 'wails:' || window.location.hostname === 'wails.localhost'
}

/** True when the desktop window runs on Linux (GTK/Wails). */
export function isLinuxWailsDesktop(): boolean {
  if (!isWailsDesktop()) return false
  const envOS = (window as unknown as Record<string, unknown> & {
    _wails?: { environment?: { OS?: string } }
  })._wails?.environment?.OS
  if (envOS !== undefined) return envOS === 'linux'
  return /linux/i.test(window.navigator.userAgent || '')
}

/**
 * Loads `/wails/runtime.js` as soon as the desktop app starts. The runtime
 * attaches the `--wails-draggable` mouse listeners when it loads; loading it
 * only on a window-button click leaves the custom header impossible to drag.
 */
export function preloadWailsRuntime(): Promise<WailsRuntime | null> {
  if (runtimeOverride === null && !isWailsDesktop()) return Promise.resolve(null)
  return loadRuntime()
}

/** Returns the Wails window-control object for this window, or null outside desktop. */
export async function wailsCurrentWindow(): Promise<WailsWindow | null> {
  if (runtimeOverride === null && !isWailsDesktop()) return null
  const runtime = runtimeOverride ?? (await loadRuntime())
  return runtime?.Window ?? null
}

/** Loads the Wails runtime module once, resolving null when unavailable. */
function loadRuntime(): Promise<WailsRuntime | null> {
  if (runtimeModule === null) {
    if (!isWailsDesktop()) {
      runtimeModule = Promise.resolve(null)
    } else {
      runtimeModule = import(/* @vite-ignore */ WAILS_RUNTIME_URL)
        .then((module) => module as WailsRuntime)
        .catch(() => null)
    }
  }

  return runtimeModule
}

/**
 * Returns a caller for one bound App method, or null when not running inside
 * the desktop window. Callers fall back to the HTTP API on null.
 */
export function appBinding<T>(method: string): T | null {
  if (runtimeOverride === null && !isWailsDesktop()) return null

  const methodName = `${APP_BINDING_PREFIX}${method}`

  return (async (...args: unknown[]) => {
    const runtime = runtimeOverride ?? (await loadRuntime())
    if (runtime === null) {
      throw new Error(`Wails runtime unavailable for binding ${methodName}`)
    }
    return runtime.Call.ByName(methodName, ...args)
  }) as T
}
