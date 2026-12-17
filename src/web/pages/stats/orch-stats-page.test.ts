import { expect, test } from "bun:test";
import { NAV_LINKS, parseRoute, SANDBOX_LINKS } from "../../router/route";

test("Stats is routed and in the nav", () => {
  expect(parseRoute("#/stats")).toEqual({ kind: "stats" });
  expect(NAV_LINKS.some((l) => l.href === "#/stats")).toBe(true);
});
test("every Sandbox link has an icon path", async () => {
  const src = await Bun.file(new URL("../../shell/NavIcons.tsx", import.meta.url)).text();
  for (const l of SANDBOX_LINKS) expect(src).toContain(`"#/sandbox/${l.screen}"`);
});
