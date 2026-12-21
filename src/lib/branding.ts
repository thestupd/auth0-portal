/**
 * The site's name and logo in the browser. Starts as this build's default and is replaced by what
 * /api/config reports (the Settings page's values) as soon as the app loads, and again when
 * someone saves the Settings page.
 */
import { useSyncExternalStore } from "react";
import { BRANDING } from "@/shared/branding";

export type SiteBranding = { appName: string; logoUrl: string };

let current: SiteBranding = { appName: BRANDING.appName, logoUrl: BRANDING.logoUrl };
const listeners = new Set<() => void>();

export function setSiteBranding(next: SiteBranding | undefined) {
  if (!next?.appName || !next.logoUrl) return;
  if (next.appName === current.appName && next.logoUrl === current.logoUrl) return;
  current = { appName: next.appName, logoUrl: next.logoUrl };
  document.title = current.appName;
  document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute("href", current.logoUrl);
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const get = () => current;

export const useSiteBranding = () => useSyncExternalStore(subscribe, get, get);
