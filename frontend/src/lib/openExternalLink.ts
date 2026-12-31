/**
 * Open an external URL in the system browser.
 * In Wails desktop mode, `window.runtime.BrowserOpenURL` opens the URL in the
 * user's default browser. In browser mode, a temporary <a> click is used.
 */
export function openExternalLink(href: string): void {
  const runtime = typeof window !== 'undefined'
    ? (window as unknown as Record<string, unknown>).runtime as Record<string, ((url: string) => void) | undefined> | undefined
    : undefined
  if (typeof runtime?.BrowserOpenURL === 'function') {
    runtime.BrowserOpenURL(href)
    return
  }
  const a = document.createElement('a')
  a.href = href
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}
