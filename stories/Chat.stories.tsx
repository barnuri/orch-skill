import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "../src/web/components/Toast";
import { Header } from "../src/web/chats/ChatView";
import { AutomationContext } from "../src/web/chats/automation-context";
import { SIDEBAR_MODE_KEY } from "../src/web/lib/sidebar-prefs";
import { VirtualMessages } from "../src/web/chats/VirtualMessages";
import { Composer } from "../src/web/chats/Composer";
import { ChatSettings } from "../src/web/chats/ChatSettings";
import { SideHead, SideRail, SideFloat, useSidebarMode } from "../src/web/chats/SidebarChrome";
import { prependOlder, sortMessages } from "../src/web/lib/chat-logic";
import type { Message } from "../src/web/lib/chat-types";

const title = "Schedule paused: בדוק את לוח האירועים השבועי: פניות, אישורי מארגנים ועדכונים";
function row(days: number, content: string, role: Message["role"] = "user"): Message {
  const created_at = new Date(Date.now() - days * 86400000).toISOString();
  return { id: `msg-${String(100 - days).padStart(3, "0")}`, chat_id: "example", role, content, created_at, finished_at: created_at, started_at: null,
    status: "done", error: null, model_used: null, input_tokens: 0, output_tokens: 0, cost_usd: null, attachments: [] };
}
function pause(days: number, reason: string): Message {
  const content = `paused after 3 failed runs in a row: ${reason}. Resume it from the Schedules list when the cause is fixed.`;
  return { ...row(days, content, "assistant"), status: "error", error: content, finished_at: null,
    parts: [{ type: "text", text: content }, { type: "automation", kind: "schedule", level: "error", title, item_id: "listing" }] };
}
const first = pause(8, 'harness "opencode" is disabled (settings.disabled_harnesses). No other harness is enabled and installed; enable one on the Harnesses page.');
const second = pause(5, 'unknown profile "weekly-events". Switch to freehand (profile example) in the composer and send again.');
const before = row(9, "Check for new enquiries.");
const between = row(6, "יש עדכון לגבי האירוע?");
const current = row(0, "There are two new enquiries today.", "assistant");

const automation = { chatId: "example", counts: { schedules: 1, loops: 0, monitors: 0, total: 1, live: false }, openList: fn(), openCreate: fn(), slash: async () => undefined };
function Chat({ messages, running, older }: { messages: Message[]; running: boolean; older?: Message[] }) {
  const [client] = useState(() => new QueryClient());
  const [drawer, setDrawer] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const side = useSidebarMode(() => setDrawer(value => !value));
  return <QueryClientProvider client={client}><ToastProvider><AutomationContext.Provider value={automation}>
  <div className="chats-layout" style={{ height: "100dvh" }} data-drawer={drawer || undefined} data-side={side.wide ? side.mode : "open"}>
    <aside className="chats-side" id="chats-side">
      <button className="side-close" aria-label="Close" onClick={() => setDrawer(false)}>×</button>
      {side.wide && side.mode === "rail" ? <SideRail waiting={false} projectId={null} onChange={side.change} onNavigate={fn()} /> : <SideHead onChange={side.change} />}
      {(!side.wide || side.mode === "open") && <div className="side"><span className="thread" aria-current="page">Event enquiries</span></div>}
    </aside>
    {side.wide && side.mode === "hidden" && <SideFloat onChange={side.change} />}
    <section className="chats-main"><div className="chat-view">
      <Header chat={{ id: "example", project_id: null, title: "Event enquiries", harness: "freehand", profile: "main", model_id: "Sonnet", session_id: null,
        status: running ? "running" : "idle", created_at: before.created_at, updated_at: current.created_at, archived_at: null }}
        options={undefined} modelUsed="Sonnet" lastReply={current} projects={[]} onOpenDrawer={() => setDrawer(true)} />
      <VirtualMessages messages={loaded && older ? prependOlder(messages, older) : sortMessages(messages)} hasOlder={!!older && !loaded} loadingOlder={false} onLoadOlder={async () => setLoaded(true)} onRetry={fn()} onOpenImage={fn()} fallbackModel="Sonnet" />
      <Composer chatId="example" blocked={null} running={running} onSend={async () => null} onStop={fn()} onOpenImage={fn()} onSchedule={fn()}
        toolbar={<ChatSettings summary="Sonnet" badge={null}>Model: Sonnet</ChatSettings>} />
    </div></section>
  </div></AutomationContext.Provider></ToastProvider></QueryClientProvider>;
}
const meta = { title: "Orch/Chat", component: Chat, parameters: { layout: "fullscreen" }, args: { messages: [current, second, between, first, before], running: false },
  beforeEach() {
    const saved = localStorage.getItem(SIDEBAR_MODE_KEY);
    localStorage.removeItem(SIDEBAR_MODE_KEY);
    return () => {
      if (saved === null) localStorage.removeItem(SIDEBAR_MODE_KEY);
      else localStorage.setItem(SIDEBAR_MODE_KEY, saved);
    };
  },
} satisfies Meta<typeof Chat>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Timeline: Story = {};
export const Adjacent: Story = { args: { messages: [current, second, first, before], running: true } };
export const History: Story = {
  ...Adjacent,
  play: async ({ canvas, userEvent }) => {
    const label = await canvas.findByText("2 schedule pauses");
    await userEvent.click(label);
    await expect(canvas.getByText(first.content)).toBeVisible();
    await expect(canvas.getByText(second.content)).toBeVisible();
  },
};
export const Controls: Story = {
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "More message actions" });
    button.focus();
    await userEvent.keyboard("{Enter}{Tab}");
    await expect(canvas.getByRole("button", { name: "Dictate" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(button).toHaveFocus();
  },
};
export const OlderPage: Story = {
  args: { messages: [second, ...Array.from({ length: 24 }, (_, i) => row(4 - i / 10, `Update ${i}`)), current], older: [second, between, first, before] },
  play: async ({ canvas }) => {
    const thread = canvas.getByTestId("thread-scroll");
    await waitFor(() => expect(thread.scrollTop).toBeGreaterThan(160));
    thread.scrollTop = 100;
    const top = (await canvas.findByText("Update 0")).getBoundingClientRect().top;
    await canvas.findByText("Start of the conversation");
    await waitFor(() => expect(Math.abs(canvas.getByText("Update 0").getBoundingClientRect().top - top)).toBeLessThan(2));
    await expect(canvas.getAllByText("Schedule pause")).toHaveLength(2);
  },
};
