import { useState } from "react";
import { Button, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { SandboxInstalledGate } from "./sandbox-installed";
import { SandboxTabs } from "./SandboxTabs";
import { TaskDetail } from "./TaskDetail";
import { TaskForm } from "./TaskForm";
import { TaskTable } from "./TaskTable";
import { useSandboxTasks } from "./use-sandbox-tasks";
import "./sandbox-tasks.css";

function Queue({ selectedId, onSelect }: { readonly selectedId: string | null; readonly onSelect: (id: string) => void }) {
  const tasks = useSandboxTasks();
  if (tasks.isPending) return <PageLoader label="Loading tasks…" onRetry={() => { void tasks.refetch(); }} />;
  if (tasks.isError) {
    return (
      <div className="page-error" role="alert">
        <h2>Tasks failed to load</h2>
        <p className="muted">{tasks.error.message}</p>
        <Button onClick={() => { void tasks.refetch(); }}>Retry</Button>
      </div>
    );
  }
  if (tasks.data.length === 0) return <EmptyState title="No tasks yet">Create a task with the form. It appears here as soon as the controller queues it.</EmptyState>;
  return <TaskTable tasks={tasks.data} selectedId={selectedId} onSelect={onSelect} />;
}

export function TasksPage() {
  return <SandboxInstalledGate><TasksContent /></SandboxInstalledGate>;
}

function TasksContent() {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <div className="sandbox-page sandbox-tasks">
      <PageHead title="Tasks" subtitle="Queue work for the sandbox agent and follow each task to its pull request." toolbar={<SandboxTabs current="tasks" />} />
      <div className="sandbox-tasks-grid">
        <div className="sandbox-tasks-main">
          <Queue selectedId={selected} onSelect={setSelected} />
          {selected === null ? null : <TaskDetail key={selected} taskId={selected} onClose={() => setSelected(null)} />}
        </div>
        <TaskForm onCreated={setSelected} />
      </div>
    </div>
  );
}
