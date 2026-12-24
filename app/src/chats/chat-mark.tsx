import type { ChatState } from "./project-chat";

/** What a reader hears of a Project chat, in the row link's name (menu-groups.tsx). */
export const chatSaid: Record<ChatState, string> = {
  runs: "Project chat runs",
  idle: "Project chat is idle",
  unknown: "Project chat state not known",
};

/**
 * The Project chat's mark beside the project's name (the human, 12-24: "indicator whether the main chat is running or
 * not"): at work, a filled dot; idle (or none yet), a quiet ring; not known (Paseo not read yet, or out of reach), a
 * short dash at half strength: three shapes, not colour alone. Each in the same 20 px box, so the name and the counts
 * never move as it changes, and a new running mark changes this file alone. The row's link says the state in words.
 */
export function ChatMark({ state }: { state: ChatState }) {
  return (
    <span
      aria-hidden="true"
      data-chat-dot={state}
      title={chatSaid[state]}
      className="grid size-5 shrink-0 place-items-center"
    >
      {state === "runs" ? (
        <span className="size-2 rounded-full bg-current" />
      ) : state === "unknown" ? (
        <span className="h-px w-2 bg-current opacity-50" />
      ) : (
        <span className="size-2 rounded-full border-[1.5px] border-current opacity-70" />
      )}
    </span>
  );
}
