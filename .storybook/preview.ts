import type { Preview } from "@storybook/react-vite";
import "../src/web/styles.css";

export default {
  globalTypes: {
    theme: { toolbar: { icon: "paintbrush", items: ["dark", "light"], dynamicTitle: true } },
    direction: { toolbar: { icon: "globe", items: ["ltr", "rtl"], dynamicTitle: true } },
  },
  initialGlobals: { theme: "dark", direction: "ltr" },
  parameters: {
    backgrounds: { disable: true },
    viewport: {
      options: {
        narrow: { name: "Narrow", styles: { width: "320px", height: "720px" }, type: "mobile" },
        phone: { name: "Phone", styles: { width: "390px", height: "844px" }, type: "mobile" },
        desktop: { name: "Desktop", styles: { width: "1440px", height: "900px" }, type: "desktop" },
      },
    },
  },
  decorators: [
    (Story, { globals }) => {
      document.documentElement.dataset.theme = globals.theme;
      document.documentElement.dir = globals.direction;
      return Story();
    },
  ],
} satisfies Preview;
