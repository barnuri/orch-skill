import { useEffect } from "react";
import { pageTitle } from "./page-title";

const FAVICON_SELECTORS = 'link[rel="icon"], link[rel="shortcut icon"]';

function faviconData(emoji: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="white"/><text x="32" y="48" text-anchor="middle" font-size="46">${emoji}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Sets the tab title and badge while a page is mounted; other favicons remain untouched. */
export function usePageTitle(status: string | null, name: string | null): void {
  useEffect(() => {
    if (status === null || name === null || name === "") {
      return;
    }
    const title = pageTitle(status, name);
    const previousTitle = document.title;
    const icons = Array.from(document.querySelectorAll<HTMLLinkElement>(FAVICON_SELECTORS));
    const previousIcons = icons.map((icon) => ({ icon, href: icon.getAttribute("href"), type: icon.getAttribute("type"), media: icon.getAttribute("media") }));
    const emoji = title.split(" ", 1)[0] ?? "⚪";
    const href = faviconData(emoji);
    for (const icon of icons) {
      icon.href = href;
      icon.removeAttribute("media");
      icon.type = "image/svg+xml";
    }
    document.title = title;
    return () => {
      document.title = previousTitle;
      for (const item of previousIcons) {
        for (const [attribute, value] of [["href", item.href], ["type", item.type], ["media", item.media]] as const) {
          if (value === null) item.icon.removeAttribute(attribute);
          else item.icon.setAttribute(attribute, value);
        }
      }
    };
  }, [status, name]);
}
