import { lazy, type ComponentType } from 'react';

const RELOADED_AT = 'pageReloadedAt';
const RETRY_AFTER_MS = 30_000;

/** Reloading is worth a try, unless the last try was moments ago and didn't help */
function claimReload(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT)) < RETRY_AFTER_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    return true;
  } catch {
    return false; // no storage, so nothing would stop a reload loop
  }
}

/**
 * Loads a page's code. When that fails, the tab is usually from an earlier release whose files
 * are gone, so the browser reloads the address, which is already the new page's, once.
 * `load` failing again soon after rejects, and the router shows ErrorPage.
 */
export async function loadPage<T>(load: () => Promise<T>, reload = () => window.location.reload()): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (!claimReload()) throw err;
    reload();
    return new Promise<T>(() => {}); // keep showing "Loading…" until the reload happens
  }
}

export const lazyPage = (load: () => Promise<{ default: ComponentType }>) => lazy(() => loadPage(load));
