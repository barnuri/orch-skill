import type { ReactNode } from "react";

const PATHS: Record<string, ReactNode> = {
  "#/": <path d="M5 4v16l14-8z" />,
  "#/chats": <path d="M4 5h16v11H9l-5 4z" />,
  "#/profiles": (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-4 3-6 7-6s7 2 7 6" />
    </>
  ),
  "#/harnesses": (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M9 10l-2 2 2 2M15 10l2 2-2 2" />
    </>
  ),
  "#/sandbox": (
    <>
      <path d="M5 4h14v16H5zM9 8h6M9 12h6M9 16h3" />
      <path d="m15.5 15.5 1.5 1.5 3-3" />
    </>
  ),
  "#/health": (
    <>
      <path d="M3 12h4l2-5 4 10 2-5h6" />
      <path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
    </>
  ),
  "#/schedules": (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  "#/reminders": (
    <>
      <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>
  ),
  "#/memory": (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v6c0 1.7 3 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3 3 7 3s7-1.3 7-3v-6" />
    </>
  ),
  "#/board": <path d="M4 4h5v16H4zM10 4h5v10h-5zM16 4h5v13h-5z" />,
  "#/learning": (
    <>
      <path d="M4 18V9M10 18V5M16 18v-7M22 18H2" />
      <path d="m3 7 6-4 6 6 6-5" />
    </>
  ),
  "#/suggestions": <path d="M12 3a6 6 0 0 0-3 11v3h6v-3a6 6 0 0 0-3-11zM10 20h4" />,
  "#/hosts": (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4M7 8h2M12 8h5M7 12h5" />
    </>
  ),
  "#/updates": (
    <>
      <path d="M12 4v10M8 10l4 4 4-4" />
      <path d="M5 19h14" />
    </>
  ),
  "#/how": (
    <>
      <circle cx="5" cy="6" r="2" />
      <circle cx="19" cy="6" r="2" />
      <circle cx="12" cy="18" r="2" />
      <path d="M7 6h10M6.4 7.6 10.6 16.4M17.6 7.6 13.4 16.4" />
    </>
  ),
  "#/stats": <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  "#/sandbox/overview": <path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" />,
  "#/sandbox/waiting": (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l2 2" />
    </>
  ),
  "#/sandbox/tasks": <path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />,
  "#/sandbox/board": <path d="M4 4h5v16H4zM10 4h5v10h-5zM16 4h5v13h-5z" />,
  "#/sandbox/results": <path d="m5 12 4 4 10-10" />,
  "#/sandbox/guardrails": <path d="M12 3l8 3v6c0 4-3 7-8 9-5-2-8-5-8-9V6z" />,
  "#/sandbox/quota": (
    <>
      <path d="M5 18a7 7 0 1 1 14 0" />
      <path d="m12 18 4-5" />
    </>
  ),
  "#/sandbox/stats": <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  "#/sandbox/chat": <path d="M4 5h16v11H9l-5 4z" />,
  "#/sandbox/setup": (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
    </>
  ),
  "#/sandbox/terminal": <path d="M3 5h18v14H3zM7 9l3 3-3 3M13 15h4" />,
  "#/sandbox/llm": <path d="M14 4h6v6M20 4l-9 9M18 14v5H5V6h5" />,
  "#/feedback": (
    <>
      <rect x="6" y="4" width="12" height="17" rx="2" />
      <path d="M9 3h6v3H9zM9.5 13l2 2 3.5-4" />
    </>
  ),
};

export function NavIcon({ href }: { href: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[href]}
    </svg>
  );
}
