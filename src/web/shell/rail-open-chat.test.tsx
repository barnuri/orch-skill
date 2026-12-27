import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Rail } from "./Rail";

test("the Chats item has an icon link that opens the chat-only page in a new tab", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "location");
  (globalThis as { location?: { origin: string } }).location = { origin: "http://x.test" };
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><Rail current="#/" collapsed={false} onToggle={() => undefined} /></QueryClientProvider>);
  if (saved === undefined) delete (globalThis as { location?: unknown }).location;
  else Object.defineProperty(globalThis, "location", saved);
  expect(html).toContain('href="http://x.test/chat?host=local"');
  expect(html).toContain('target="_blank"');
  expect(html).toContain('aria-label="Open chat-only in a new tab"');
  expect(html.match(/rail-open/g)?.length).toBe(1);
});
