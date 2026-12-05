import { test, expect, type Page } from '@playwright/test';

/**
 * Visual regression snapshots of the app shell (`npm run test:visual`).
 *
 * The suite mocks the workspace API and loads the UI from the Vite dev server
 * that `playwright.config.ts` starts itself, so it needs no hand-started server.
 *
 * Only Chromium baselines are maintained: the committed set is chromium-only,
 * and letting the other projects run would silently write new baselines nobody
 * reviews. They are skipped at collection time instead.
 *
 * These snapshots cover the empty-workspace shell (sidebar, header, fresh
 * workspace guide), not the block editor: the editor only appears once a
 * document is open, and its caret/selection state is not reproducible enough to
 * snapshot. Regenerating after the Editor.js migration therefore captures the
 * current app shell, which is the region the ProseMirror baselines no longer
 * matched.
 *
 * Determinism: web fonts are awaited and animations/transitions are disabled
 * before the screenshot, because a pending font swap or a running entrance
 * animation otherwise produces pixel churn between runs. The screenshot
 * threshold is left at the configured default so a genuine difference still
 * fails.
 */

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chromium visual baselines are maintained');

/** Stop CSS animations/transitions before the app boots. */
async function freezeMotion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const css =
      '*,*::before,*::after{animation:none !important;transition:none !important;caret-color:transparent !important;}';
    const inject = () => {
      const style = document.createElement('style');
      style.textContent = css;
      (document.head ?? document.documentElement).append(style);
    };
    inject();
    document.addEventListener('DOMContentLoaded', inject, { once: true });
  });
}

/** Apply a theme exactly as ThemeProvider does (root class + dataset + color-scheme). */
async function applyTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((value) => {
    const root = document.documentElement;
    root.classList.toggle('dark', value === 'dark');
    root.dataset.theme = value;
    root.style.setProperty('color-scheme', value);
  }, theme);
}

/** Wait for web fonts and two animation frames so text metrics are final. */
async function waitForPaint(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** Open the mocked shell, force a theme, settle, and screenshot it. */
async function capture(
  page: Page,
  options: { theme: 'light' | 'dark'; viewport: { width: number; height: number }; name: string },
): Promise<void> {
  await freezeMotion(page);
  await page.setViewportSize(options.viewport);
  await page.goto('/');
  await page.waitForSelector('text=FRESH WORKSPACE');
  await applyTheme(page, options.theme);
  await waitForPaint(page);
  await expect(page).toHaveScreenshot(options.name);
}

test.describe('Visual Regression Tests', () => {
  test.beforeEach(async ({ page }) => {
    // Mock API responses for the app to load
    await page.route('**/api/workspace', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          scope: 'local',
          workspacePath: '/tmp/flow-workspace',
          flowPath: '/tmp/flow-workspace/.flow',
          configPath: '/tmp/flow-workspace/.flow/config/config.toml',
          indexPath: '/tmp/flow-workspace/.flow/config/flow.index',
          homePath: 'data/home.md',
          guiPort: 4812,
          panelWidths: { leftRatio: 0.31, rightRatio: 0.22 }
        })
      });
    });

    await page.route('**/api/graphs', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          home: {
            id: 'home',
            type: 'home',
            title: 'Home',
            description: '',
            path: 'data/home.md',
            body: '# Home\n'
          },
          graphs: []
        })
      });
    });

    await page.route('**/api/graphs/note', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'note',
          availableGraphs: [],
          graphItems: {}
        })
      });
    });

    await page.route('**/api/graphs/task', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'task',
          availableGraphs: [],
          graphItems: {}
        })
      });
    });

    await page.route('**/api/graphs/command', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'command',
          availableGraphs: [],
          graphItems: {}
        })
      });
    });
  });

  test('light theme desktop', async ({ page }) => {
    await capture(page, { theme: 'light', viewport: { width: 1920, height: 1080 }, name: 'light-theme-desktop.png' });
  });

  test('dark theme desktop', async ({ page }) => {
    await capture(page, { theme: 'dark', viewport: { width: 1920, height: 1080 }, name: 'dark-theme-desktop.png' });
  });

  test('light theme tablet', async ({ page }) => {
    await capture(page, { theme: 'light', viewport: { width: 768, height: 1024 }, name: 'light-theme-tablet.png' });
  });

  test('dark theme tablet', async ({ page }) => {
    await capture(page, { theme: 'dark', viewport: { width: 768, height: 1024 }, name: 'dark-theme-tablet.png' });
  });

  test('light theme mobile', async ({ page }) => {
    await capture(page, { theme: 'light', viewport: { width: 375, height: 667 }, name: 'light-theme-mobile.png' });
  });

  test('dark theme mobile', async ({ page }) => {
    await capture(page, { theme: 'dark', viewport: { width: 375, height: 667 }, name: 'dark-theme-mobile.png' });
  });

});
