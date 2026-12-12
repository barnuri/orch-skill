import { useCallback, useEffect, useRef, useState } from "react";

import type { InstallStatus } from "../../../shared/dto/sandbox-install";
import { describeFailure, type ApiResult } from "../../api/result";
import { installerApi, streamInstallEvents } from "../../api/sandbox";
import { parseSse } from "./sse";

const MAX_LINES = 500;

export interface InstallerView {
  readonly status: InstallStatus | null;
  readonly lines: readonly string[];
  readonly busy: boolean;
  readonly error: string;
  readonly check: () => void;
  readonly apply: () => void;
}

/** Loads the install state, follows the live output while an install runs, and exposes the two buttons. */
export function useInstaller(): InstallerView {
  const [status, setStatus] = useState<InstallStatus | null>(null);
  const [lines, setLines] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);

  const take = useCallback((result: ApiResult<InstallStatus>, fallback: string): void => {
    if (result.kind === "ok") {
      setStatus(result.body);
      setLines(result.body.lines);
      setError("");
    } else {
      setError(describeFailure(result, fallback));
    }
  }, []);

  const follow = useCallback((from: number): void => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    let buffer = "";
    void streamInstallEvents(from, (chunk) => {
      const parsed = parseSse(buffer + chunk);
      buffer = parsed.rest;
      const added = parsed.events.filter((event) => event.kind === "line").map((event) => event.text);
      if (added.length > 0) setLines((current) => [...current, ...added].slice(-MAX_LINES));
    }, controller.signal)
      .catch(() => undefined)
      .then(async () => {
        if (!controller.signal.aborted) take(await installerApi.status(), "Could not read the install state");
      });
  }, [take]);

  useEffect(() => {
    let live = true;
    void installerApi.status().then((result) => {
      if (!live) return;
      take(result, "Could not read the install state");
      if (result.kind === "ok" && result.body.state === "running") follow(result.body.lineCount);
    });
    return () => {
      live = false;
      abort.current?.abort();
    };
  }, [take, follow]);

  const check = useCallback((): void => {
    setBusy(true);
    setError("");
    void installerApi.check().then((result) => {
      take(result, "The check failed");
      setBusy(false);
    });
  }, [take]);

  const apply = useCallback((): void => {
    const plan = status?.plan;
    if (plan === null || plan === undefined) return;
    setBusy(true);
    setError("");
    setLines([]);
    void installerApi.apply(plan.id).then((result) => {
      take(result, "The install did not start");
      setBusy(false);
      if (result.kind === "ok") follow(0);
    });
  }, [status, take, follow]);

  return { status, lines, busy, error, check, apply };
}
