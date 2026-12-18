import { useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";

import { bridge } from "./bridge";
import type { Profile } from "./contract";
import { readProfiles } from "./profiles";

export function GuidedLogin({ profile }: { profile: Profile }) {
  const pair = useRun(bridge.api["profiles.pair"]);
  const refresh = useRun(readProfiles);
  const result = pair.data;

  const id = profile.id;
  const attempt = result?.attempt;
  const action = () => (attempt ? ("cancel" as const) : ("start" as const));
  const role = () => (result?.phase === "failed" ? "alert" : "status");
  const label = () => (attempt ? "Cancel login" : "Start guided login");

  return (
    <details className="px-3 text-xs">
      <summary className="cursor-pointer py-3 font-medium">Guided sign-in</summary>
      <div
        className="space-y-2 rounded-lg border p-3"
        ref={(node) => {
          if (!node || !attempt) return;
          const timer = setTimeout(() => {
            void pair
              .runAsync({ input: { action: "poll", id, attempt } })
              .then((answer) => {
                if (answer.phase !== "waiting") refresh.run({ input: {} });
              })
              .catch(() => undefined);
          }, 1500);
          return () => clearTimeout(timer);
        }}
      >
        <p>
          {profile.base === "claude"
            ? "Claude opens a browser. Approve there and the CLI receives the callback automatically. If you get a manual code, restart with Sign in and use the terminal prompt."
            : "Approve the one-time code only on OpenAI’s device page. Device login must be enabled on your account."}{" "}
          The CLI saves your login for {profile.label}. Never share a code in chat.
        </p>
        {result?.url ? (
          <a
            className="inline-flex min-h-10 items-center underline"
            target="_blank"
            rel="noreferrer noopener"
            href={result.url}
          >
            Open provider approval
          </a>
        ) : null}
        {result?.code ? <p className="select-all font-mono text-lg">{result.code}</p> : null}
        {result ? <p role={role()}>{result.message}</p> : null}
        <Button
          variant="plain"
          disabled={pair.status === "pending"}
          onClick={() => pair.run({ input: { action: action(), id, attempt: attempt ?? "" } })}
        >
          {label()}
        </Button>
      </div>
    </details>
  );
}
