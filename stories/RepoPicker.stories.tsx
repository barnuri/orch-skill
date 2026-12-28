import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ComponentProps } from "react";
import { expect, fn } from "storybook/test";
import { RepoPicker } from "../src/web/pages/sandbox/RepoPicker";
import "../src/web/pages/sandbox/chat-sessions.css";

function Picker(args: ComponentProps<typeof RepoPicker>) {
  const [selected, setSelected] = useState(args.value);
  return (
    <RepoPicker
      {...args}
      value={selected}
      onChange={(value) => {
        args.onChange(value);
        setSelected(value);
      }}
    />
  );
}

const meta = {
  title: "Agent Sandbox/Repository picker",
  component: RepoPicker,
  args: {
    repos: [
      { full_name: "demo/api", privacy: "no-train" },
      { full_name: "demo/site", privacy: "any" },
    ],
    value: ["demo/api"],
    onChange: fn(),
  },
  render: (args) => <Picker key={args.value.join(",")} {...args} />,
} satisfies Meta<typeof RepoPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, userEvent }) => {
    const site = canvas.getByRole("checkbox", { name: "demo/site" });
    await expect(canvas.getByRole("checkbox", { name: "demo/api" })).toBeDisabled();
    site.focus();
    await userEvent.keyboard(" ");
    await expect(site).toBeChecked();
  },
};
export const Disabled: Story = { args: { disabled: true } };
export const Rtl: Story = { globals: { direction: "rtl" }, args: { label: "מאגרי קוד" } };
