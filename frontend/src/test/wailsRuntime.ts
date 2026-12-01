import { setWailsRuntime } from '../lib/wailsBindings'

/** Handler for one bound Go method, keyed by its Go method name. */
type WailsBindingHandlers = Record<string, (...args: never[]) => Promise<unknown>>

/**
 * Installs a stand-in Wails v3 runtime for tests. The stub dispatches on the
 * bound method's fully qualified Go name, so tests exercise the same name
 * construction the desktop runtime receives (e.g.
 * `github.com/lex/flow/internal/desktop.App.UpdateDocument`).
 */
export function stubWailsBindings(handlers: WailsBindingHandlers): void {
  setWailsRuntime({
    Call: {
      ByName: (methodName: string, ...args: unknown[]) => {
        const method = methodName.slice(methodName.lastIndexOf('.') + 1)
        const handler = handlers[method]
        if (handler === undefined) {
          return Promise.reject(new Error(`unexpected Wails binding: ${methodName}`))
        }
        return (handler as (...handlerArgs: unknown[]) => Promise<unknown>)(...args)
      },
    },
  })
}

/** Removes the stand-in runtime, restoring the real `/wails/runtime.js` loader. */
export function resetWailsBindings(): void {
  setWailsRuntime(null)
}
