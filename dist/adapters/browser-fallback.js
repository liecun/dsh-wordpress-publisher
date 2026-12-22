/**
 * Reserved browser-fallback contract.
 *
 * Phase 1 ships no browser automation dependency. Playwright/Chromium are
 * intentionally absent because this server has limited memory; a future
 * opt-in adapter can implement this interface without changing the shared
 * Article model or the tool surface. Nothing in the package loads or registers
 * a browser driver by default.
 */
export const BROWSER_FALLBACK_ENABLED_BY_DEFAULT = false;
