import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { SessionList } from "../src/web/pages/sandbox/SessionList";
import "../src/web/pages/sandbox/sandbox.css";
import "../src/web/pages/sandbox/chat-sessions.css";

const meta = {
  title: "Agent Sandbox/Chat sessions",
  component: SessionList,
  args: {
    state: "ready",
    message: "",
    sessions: [
      {
        id: "build",
        title: "Trace the release build",
        repos: ["demo/api", "demo/site"],
        running: true,
        waiting: false,
      },
      { id: "review", title: "Review the migration", repos: ["demo/api"], running: false, waiting: true },
    ],
    activeId: "build",
    onNew: fn(),
    onSelect: fn(),
    onRetry: fn(),
  },
} satisfies Meta<typeof SessionList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Review the migration/ }));
    await expect(args.onSelect).toHaveBeenCalledWith("review");
  },
};
export const Loading: Story = { args: { state: "loading", sessions: [] } };
export const Empty: Story = {
  args: { sessions: [], activeId: null },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("No chats yet")).toBeVisible();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect(args.onNew).toHaveBeenCalled();
  },
};
export const Error: Story = {
  args: { state: "error", message: "The dispatcher is unavailable. Try again.", sessions: [] },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};
export const Narrow: Story = {
  globals: { viewport: { value: "narrow" } },
  args: {
    sessions: meta.args.sessions.map((session) => ({
      ...session,
      title: `${session.title} across all repositories. `.repeat(6).slice(0, 200),
    })),
  },
};
