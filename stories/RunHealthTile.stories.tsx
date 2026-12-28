import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "storybook/test";
import { RunHealthTile } from "../src/web/runs/HealthTile";
import type { RunFindingsSummary } from "../src/web/runs/schemas";
import "../src/web/runs/runs.css";

const findings: RunFindingsSummary = {
  run: "release",
  total: 5,
  labels: { caught: 3, missed: 1, false_positive: 0, unlabelled: 1 },
  by_code: [
    { code: "stalled", count: 3 },
    { code: "unverified", count: 2 },
  ],
};

// Seed the observer state only. Disabled queries cannot reach the dashboard or refetch on focus.
const meta = {
  title: "Orch/Run health",
  component: RunHealthTile,
  args: { runId: findings.run, live: false },
  loaders: [
    async ({ parameters }) => {
      const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
      const queryKey = [`run-findings:${findings.run}:`];
      if (parameters.failure) {
        await client.prefetchQuery({ queryKey, queryFn: () => Promise.reject(new globalThis.Error("Unavailable")) });
      } else if (parameters.summary) {
        client.setQueryData(queryKey, parameters.summary);
      }
      return { client };
    },
  ],
  decorators: [
    (Story, { loaded }) => (
      <QueryClientProvider client={loaded.client}>
        <Story />
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof RunHealthTile>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  parameters: { summary: findings },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("5 findings")).toBeVisible();
  },
};
export const Loading: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Loading findings");
  },
};
export const Error: Story = {
  parameters: { failure: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Findings could not be loaded");
  },
};
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No findings")).toBeVisible();
  },
  parameters: {
    summary: {
      run: findings.run,
      total: 0,
      by_code: [],
      labels: { caught: 0, missed: 0, false_positive: 0, unlabelled: 0 },
    } satisfies RunFindingsSummary,
  },
};
