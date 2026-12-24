import { useRef, type ReactNode } from "react";

import type { LoginRoom, LoginBook } from "./account-contract";
import { Service } from "./one-service";

export const vendors: Record<string, string> = { claude: "Claude", codex: "Codex" };

// Age in place like the sample, even when the tab was left open. A reset
// without another observation never makes the balance look freshly measured.
export function Reading({ room, name }: { room: LoginRoom; name: ReactNode }) {
  const { left, at, resetsAt, failed } = room;
  const read = Date.parse(at);
  const timestamp = useRef<HTMLSpanElement>(null);
  const issue = () => {
    if (!failed) return null;
    return /^(expired|rejected|request failed: status (401|403))$/.test(failed.why)
      ? "Sign in again"
      : "Try again later";
  };
  const problem = issue();
  const color = () =>
    left === 0 ? "text-signal-text" : left !== null && left < 25 ? "text-working" : "";

  return (
    <>
      <span className="min-w-0 flex-1 wrap-anywhere">
        {name}
        <span ref={timestamp} key={at + left} className="block text-xs text-muted-foreground" />
      </span>
      <span className="shrink-0 text-right text-muted-foreground tabular-nums">
        <span
          key={at + left}
          className={color()}
          ref={(number) => {
            const node = timestamp.current;
            if (!node || left === null || !Number.isFinite(read)) return;
            if (!number) return;

            const age = (now: number) => {
              const minutes = Math.floor((now - read) / 60_000);
              if (minutes < 0) return "";
              return minutes < 1
                ? "just now"
                : minutes < 60
                  ? minutes + " min ago"
                  : minutes < 2880
                    ? Math.round(minutes / 60) + " h ago"
                    : Math.round(minutes / 1440) + " d ago";
            };
            const tick = () => {
              const now = Date.now();
              const minutes = Math.floor((now - read) / 60_000);
              node.textContent = age(now);
              number.textContent = minutes < 0 ? "Not known" : Math.round(left) + "% left";
              number.classList.toggle(
                "opacity-60",
                Boolean(failed) || minutes >= 60 || Date.parse(resetsAt) <= now,
              );
            };

            tick();
            const timer = setInterval(tick, 60_000);
            document.addEventListener("visibilitychange", tick);
            return () => {
              clearInterval(timer);
              document.removeEventListener("visibilitychange", tick);
            };
          }}
        >
          {problem ? "" : "Not known"}
        </span>
        {problem && <span className="block text-signal-text">{problem}</span>}
      </span>
    </>
  );
}

type Row = { key: string; content: ReactNode };

export function ReadAccounts({ book }: { book: LoginBook }) {
  const rows = Map.groupBy(book.logins, (one) => one.harness);
  const services = [...rows].map(([harness, logins]) => ({
    vendor: vendors[harness] ?? harness,
    accounts: logins
      .sort((a, b) => (b.room.left ?? -1) - (a.room.left ?? -1))
      .map((one, i): Row => {
        const name =
          one.places.find((place) => place.signInLabel)?.signInLabel ||
          (one.kind !== "subscription" &&
            one.places.find((place) => place.profileLabel)?.profileLabel) ||
          (one.kind === "token" ? "Token " : "Account ") + (i + 1);
        return { key: one.key, content: <Reading room={one.room} name={name} /> };
      }),
  }));
  if (book.github?.length) {
    services.push({
      vendor: "GitHub",
      accounts: book.github.map((name) => ({
        key: name,
        content: (
          <>
            <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
            <span className="text-muted-foreground">Configured</span>
          </>
        ),
      })),
    });
  }

  const partial = book.servers.some((server) => server.note);
  return (
    <>
      {services.length > 0 && (
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {services.map(({ vendor, accounts }) => (
            <section key={vendor} className="py-3">
              <h2 className="px-4">
                <Service name={vendor} />
              </h2>
              <ul>
                {accounts.map(({ key, content }) => (
                  <li
                    key={key}
                    className={
                      "flex items-center justify-between gap-2 pl-12 pr-4 " +
                      (accounts.length === 1
                        ? "mt-0.5 text-xs text-muted-foreground"
                        : "min-h-14 text-sm")
                    }
                  >
                    {content}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {partial ? (
        <p className="mt-3 text-sm">Couldn’t read all accounts.</p>
      ) : (
        !services.length && <p>No accounts.</p>
      )}
    </>
  );
}
