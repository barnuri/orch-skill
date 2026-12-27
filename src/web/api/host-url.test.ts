import { describe, expect, test } from "bun:test";

import { chatOnlyUrl } from "../chats/chat-only-link";
import { hostSearch } from "./hosts";

describe("host in the page URL", () => {
  test("sets the host and keeps the other parameters", () => {
    expect(hostSearch("", "windows-pc")).toBe("?host=windows-pc");
    expect(hostSearch("?folder=a&host=local", "windows-pc")).toBe("?folder=a&host=windows-pc");
  });

  test("a chat-only link names its host", () => {
    expect(chatOnlyUrl("http://h", "c1", "windows-pc")).toBe("http://h/chat/c1?host=windows-pc");
    expect(chatOnlyUrl("http://h", "c1")).toBe("http://h/chat/c1");
  });
});
