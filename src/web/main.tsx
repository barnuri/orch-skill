import "./zod-config";
import "./pwa/head";
import { PwaChrome } from "./pwa/PwaChrome";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { trackHostUrl } from "./api/hosts";
import { adoptTokenFromUrl } from "./api/token";
import { installChunkReload } from "./lib/chunk-reload";
import { queryClient } from "./api/queries";
import { ConfirmProvider } from "./components/ConfirmDialog";
import { ToastProvider } from "./components/Toast";
import { AppShell } from "./shell/AppShell";

adoptTokenFromUrl();
trackHostUrl();
installChunkReload();

const root = document.getElementById("root");
if (root === null) {
  throw new Error("missing #root");
}
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <ToastProvider>
      <ConfirmProvider>
        <AppShell />
        <PwaChrome />
      </ConfirmProvider>
    </ToastProvider>
  </QueryClientProvider>,
);
