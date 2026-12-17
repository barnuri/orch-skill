import { expect, test } from "bun:test";
import { parseDeviceCode } from "./device-code";

test("copilot", () => {
  expect(parseDeviceCode("! First copy your one-time code: 8F43-6FCF\nOpen https://github.com/login/device in your browser.")).toEqual({ url: "https://github.com/login/device", code: "8F43-6FCF" });
});
test("kiro", () => {
  expect(parseDeviceCode("Confirm the code ABCD-EFGH at https://view.awsapps.com/start/#/device?user_code=ABCD-EFGH.")).toEqual({ url: "https://view.awsapps.com/start/#/device?user_code=ABCD-EFGH", code: "ABCD-EFGH" });
});
test("cursor url only, ansi", () => {
  expect(parseDeviceCode("\u001b[1mOpen\u001b[0m https://cursor.com/loginDeepControl?challenge=x&uuid=y")).toEqual({ url: "https://cursor.com/loginDeepControl?challenge=x&uuid=y" });
});
test("none", () => { expect(parseDeviceCode("starting")).toBeNull(); });
