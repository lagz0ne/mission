import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";

export function Vendor({ name }: { name: string }) {
  const marks: Record<string, ReactNode> = {
    Claude: (
      <path
        fill="#de8967"
        d="M10 1h2l1 7 4-7 2 1-4 8 8-4 1 2-8 4 7 1v2l-8-1 6 6-2 1-6-6 1 8h-2l-1-8-4 8-2-1 4-8-8 4-1-2 8-4-7-1V9l8 1-6-6 2-1 6 6Z"
      />
    ),
    Codex: (
      <g
        stroke="currentColor"
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 20a5.5 5.5 0 0 1-2-10.6A8.2 8.2 0 0 1 20 10a5.4 5.4 0 0 1-2 10Z" />
        <path d="m8 10 3 3-3 3m5 0h3" />
      </g>
    ),
    GitHub: (
      <path
        fill="currentColor"
        d="M12 .7a11.5 11.5 0 0 0-3.6 22.4v-2.8c-3.4.8-4.1-1.5-4.1-1.5-.6-1.4-1.4-1.7-1.4-1.7-1-.7.1-.7.1-.7 1.2.1 1.9 1.2 1.9 1.2 1 1.8 2.7 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.9-.3-5.7-1.4-5.7-6a4.7 4.7 0 0 1 1.3-3.3c-.1-.4-.6-1.7.1-3.4 0 0 1.1-.4 3.6 1.3a13 13 0 0 1 7 0c2.5-1.7 3.6-1.3 3.6-1.3.7 1.7.2 3 .1 3.4a4.7 4.7 0 0 1 1.3 3.3c0 4.6-2.8 5.7-5.7 6 .5.4.9 1.2.9 2.4v3.7A11.5 11.5 0 0 0 12 .7Z"
      />
    ),
    Cloudflare: (
      <>
        <path
          fill="#f48120"
          d="M.3 17a3 3 0 0 1 2-3.5A4 4 0 0 1 7 9.4a6.3 6.3 0 0 1 12.1 1.4l-1.5 4-11 .6 10 .4-1 1.2Z"
        />
        <path fill="#faac54" d="M16.6 17l1.6-1.3 3.5-.3-3.3-.3 1.3-4A5.2 5.2 0 0 1 24 17Z" />
      </>
    ),
  };
  return (
    <span className="size-5 shrink-0" aria-hidden="true">
      {marks[name] ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {marks[name]}
        </svg>
      ) : (
        <KeyRound className="size-5" />
      )}
    </span>
  );
}

export function Service({ name }: { name: string }) {
  return (
    <span className="flex items-center gap-3 text-base font-medium">
      <Vendor name={name} />
      {name}
    </span>
  );
}
