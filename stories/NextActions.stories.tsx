import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { NEXT_OPEN_KEY, NextActions } from "../src/web/runs/RunNextActions";
import "../src/web/runs/runs.css";

const meta = {
  title: "Orch/Next actions",
  component: NextActions,
  args: {
    actions: [
      { kind: "fix_error", node: "build", requirement: null, text: "Review the failed package build." },
      { kind: "start_node", node: "verify", requirement: null, text: "Run the browser checks." },
    ],
    onSelect: fn(),
  },
  beforeEach() {
    const previous = localStorage.getItem(NEXT_OPEN_KEY);
    localStorage.setItem(NEXT_OPEN_KEY, "0");
    return () => {
      if (previous === null) {
        localStorage.removeItem(NEXT_OPEN_KEY);
      } else {
        localStorage.setItem(NEXT_OPEN_KEY, previous);
      }
    };
  },
} satisfies Meta<typeof NextActions>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Collapsed: Story = {};
export const Expanded: Story = {
  play: async ({ canvas, args, userEvent }) => {
    const toggle = canvas.getByRole("button", { name: "Next" });
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(canvas.getByRole("button", { name: "verify" }));
    await expect(args.onSelect).toHaveBeenCalledWith("verify");
  },
};
