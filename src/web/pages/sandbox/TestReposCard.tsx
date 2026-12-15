import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { SandboxTestRepos } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { ApiFailure } from "../../api/queries";
import type { NonOk } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { SetupCard } from "./SetupCard";
import { sandboxErrorText } from "./sandbox-error";

export function parsePatterns(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((p) => p.trim()).filter((p) => p !== ""))];
}

/** Repos whose pull requests and failed tasks never count toward Needs you or the Overview. */
export function TestReposCard() {
  const client = useQueryClient();
  const key = `${hostQueryKey()}:sandbox-test-repos`;
  const [text, setText] = useState("");
  const view = useQuery({
    queryKey: [key],
    queryFn: async (): Promise<SandboxTestRepos> => {
      const result = await sandboxApi.testRepos();
      if (result.kind !== "ok") throw new ApiFailure(result as unknown as NonOk);
      return result.body;
    },
  });
  useEffect(() => { if (view.data !== undefined) setText(view.data.patterns.join("\n")); }, [view.data]);
  const save = useMutation({
    mutationFn: async (patterns: string[]) => {
      const result = await sandboxApi.saveTestRepos(patterns);
      if (result.kind !== "ok") throw new ApiFailure(result as unknown as NonOk);
      return result.body;
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: [key] });
      await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:sandbox-overview`) });
    },
  });
  if (view.isPending) return <SetupCard title="Test repos" wide><PageLoader label="Loading test repos…" onRetry={() => void view.refetch()} /></SetupCard>;
  if (view.isError) return <SetupCard title="Test repos" wide><div className="page-error" role="alert"><p className="muted">{sandboxErrorText(view.error.message)}</p><Button onClick={() => void view.refetch()}>Retry</Button></div></SetupCard>;
  const data = view.data;
  return (
    <SetupCard
      title="Test repos"
      wide
      hint="Pull requests and failed tasks of these repos never count toward Needs you or the Overview. They stay in Tasks and Results under a test repo badge."
      aside={<Chip status={data.configured ? "done" : "skipped"}>{data.configured ? "saved" : "suggested"}</Chip>}
    >
      {save.isError ? <p className="sbx-line" role="alert">{sandboxErrorText(save.error.message)}</p> : null}
      <textarea className="sbx-textarea" aria-label="Test repo patterns" rows={4} value={text} placeholder="barnuri/agent-sandbox-scratch*" onChange={(e) => setText(e.target.value)} />
      <p className="sbx-line"><span className="sbx-key">Matching</span> {data.matching.length === 0 ? "no known repo" : data.matching.join(", ")}</p>
      <div className="sbx-repo-tools">
        <Button disabled={save.isPending} onClick={() => save.mutate(parsePatterns(text))}>Save</Button>
        {data.suggested.length > 0 ? <Button disabled={save.isPending} onClick={() => save.mutate([...data.suggested])}>{`Use suggestion (${data.suggested.join(", ")})`}</Button> : null}
      </div>
    </SetupCard>
  );
}
