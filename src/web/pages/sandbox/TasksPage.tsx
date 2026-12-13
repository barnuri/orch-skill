import { sandboxErrorText } from "./sandbox-error";
import { useState } from "react";
import { Button, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { SandboxInstalledGate } from "./sandbox-installed";
import { TaskDetail } from "./TaskDetail";
import { TaskForm } from "./TaskForm";
import { TaskGroupRow } from "./TaskGroupRow";
import { TaskTable } from "./TaskTable";
import { groupChildIds } from "./task-view";
import { useSandboxGroups } from "./use-sandbox-groups";
import { useSandboxTasks } from "./use-sandbox-tasks";
import "./sandbox.css";
import "./sandbox-tasks.css";

function Queue({ selectedId, onSelect }: { readonly selectedId: string | null; readonly onSelect: (id: string) => void }) {
  const tasks = useSandboxTasks();
  const groups = useSandboxGroups();
  if (tasks.isPending) return <PageLoader label="Loading tasks…" onRetry={() => { void tasks.refetch(); }} />;
  if (tasks.isError) {
    return (
      <div className="page-error" role="alert">
        <h2>Tasks failed to load</h2>
        <p className="muted">{sandboxErrorText(tasks.error.message)}</p>
        <Button onClick={() => { void tasks.refetch(); }}>Retry</Button>
      </div>
    );
  }
  const groupList = groups.data ?? [];
  const inGroup = groupChildIds(groupList);
  const loose = tasks.data.filter((task) => !inGroup.has(task.id));
  if (loose.length === 0 && groupList.length === 0) return <EmptyState title="No tasks yet">Create a task with the form. It appears here as soon as the dispatcher queues it.</EmptyState>;
  return (
    <div className="sandbox-queue">
      {groupList.map((group) => <TaskGroupRow key={group.id} group={group} />)}
      {loose.length === 0 ? null : <TaskTable tasks={loose} selectedId={selectedId} onSelect={onSelect} />}
    </div>
  );
}

export function TasksPage() {
  return <SandboxInstalledGate><TasksContent /></SandboxInstalledGate>;
}

/** One query parameter of the current `#/sandbox/...?x=y` hash, for links from the Overview page. */
export function hashParam(name: string): string | null {
  const query = window.location.hash.split("?")[1];
  const value = query === undefined ? null : new URLSearchParams(query).get(name);
  return value === null || value === "" ? null : value;
}

function TasksContent() {
  const [selected, setSelected] = useState<string | null>(() => hashParam("task"));
  return (
    <div className="sbx-page sandbox-tasks">
      <div className="sandbox-tasks-grid">
        <TaskForm onCreated={setSelected} />
        <div className="sandbox-tasks-main"><Queue selectedId={selected} onSelect={setSelected} /></div>
      </div>
      {selected === null ? null : <TaskDetail key={selected} taskId={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
