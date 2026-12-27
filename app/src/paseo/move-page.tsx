import { operation } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, Check, CircleDot, Folder, Laptop, Wrench } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { bridge } from "./bridge";
import { clock } from "./chat-time";
import type { MoveLogin, MoveRow } from "./move-contract";
import { group, heading, icon, Line } from "./move-line";
import { moveTitle, type MoveStart } from "./move-panel";
import { Vendor } from "./one-service";
import { screen } from "./screen";

type Choice = { row?: MoveRow; change?: boolean; target?: MoveLogin };
const select = operation({ label: "move.select", run: (_, { input }: { input: Choice }) => input });

function Login({
  row,
  login,
  role,
  choose,
}: {
  row: Pick<MoveRow, "vendor" | "model">;
  login: MoveLogin;
  role?: "Lead" | "Doer";
  choose?: () => void;
}) {
  const device = useData(clock({}));
  const { room, name } = login;
  const when = room && device.instant(room.at);
  const detail = [
    name,
    role && row.model,
    when && device.day.format(when) + " " + device.short.format(when),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Line
      mark={<Vendor name={row.vendor} />}
      name={(role ? role + " · " : "") + row.vendor}
      detail={detail}
      value={room ? room.left + "% left" : "Not known"}
      tone={room && room.left < 25 ? "text-working" : undefined}
      choose={choose}
    />
  );
}

function Parts({ row, change }: { row: MoveRow; change: () => void }) {
  return (
    <div className={group}>
      <Login row={row} login={row.current} role="Lead" choose={change} />
      {row.doers.map((one, i) => (
        <Login key={i} row={one} login={one.login} role="Doer" />
      ))}
      <Line
        mark={<Laptop className={icon} />}
        name="Machine"
        detail={row.machine}
        value={row.reach}
      />
      {row.tools.length > 0 && (
        <Line mark={<Wrench className={icon} />} name="Tools" detail={row.tools.join(", ")} />
      )}
    </div>
  );
}

// The call belongs to this mounted choice. Leaving Review discards it, even if it finishes later.
function Review({ row, target }: { row: MoveRow; target: MoveLogin }) {
  const device = useData(clock({}));
  const read = useRun(bridge.api["move.read"]);

  const tab = useResource(screen);
  const until = useRef(0);
  const check = () => {
    until.current = Date.now() + 60_000;
    read.run({
      input: {
        kind: "check",
        mission: row.mission,
        part: "lead",
        server: row.server,
        agent: row.agent,
        from: row.current.profile,
        to: target.profile,
        fromMark: row.current.mark,
        toMark: target.mark,
      },
    });
  };

  const old = () => read.isIdle && until.current !== 0;
  const pending = read.isPending || (read.isIdle && !old());
  const current = () =>
    !pending && !read.isError && read.data?.kind === "check" ? read.data.answer : null;
  const answer = current();
  const passed = () => (answer?.canMove ? answer.checks : []);

  const when = answer && device.instant(answer.since);
  const decision = () => {
    if (old()) return "This check is old. Check again.";
    if (pending) return "Checking…";
    if (read.data?.kind === "unsupported") {
      return "This server's Mission can't check a move yet.";
    }
    if (!answer) return "The check gave no answer. Try Check again.";
    return answer.canMove ? "Ready to move" : answer.checks.find((one) => !one.ok)?.message;
  };
  return (
    <>
      <h2 className={heading}>
        From {row.vendor} · {row.current.name}
        {row.model && " · " + row.model}
      </h2>
      <div className={group}>
        <Login row={row} login={target} />
      </div>
      <h2 className={heading}>
        Checks on {row.machine}
        {when && " · " + device.short.format(when)}
      </h2>
      <div
        className={group}
        ref={(node) => {
          if (!node || old()) return;
          if (read.isIdle) check();
          if (!pending && !passed().length) return;

          // Reset also discards an in-flight reply if the tab went away during the check.
          const left = until.current - Date.now();
          if (!tab.visible() || left <= 0) return read.reset();
          const timer = setTimeout(read.reset, left);
          const stop = tab.watch(read.reset);
          return () => {
            clearTimeout(timer);
            stop();
          };
        }}
      >
        <div role="status" className="px-4 py-3 font-medium">
          {decision()}
        </div>
        {passed().map((one) => (
          <Line key={one.code} mark={<Check className={icon} />} name={one.message} />
        ))}
        {answer?.stays.map((one) => (
          <Line key={one.kind} mark={<Laptop className={icon} />} name={one.why} />
        ))}
      </div>
      {answer && (
        <p className="mt-3 text-sm text-muted-foreground">
          The chat stays. The new session gets the end of the conversation.
        </p>
      )}
      <Button variant="plain" className="mt-4 w-full" disabled={pending} onClick={check}>
        Check again
      </Button>
    </>
  );
}

export function MovePage({ start, close }: { start: MoveStart; close: () => void }) {
  const view = useRun(select);
  const initial = () => (start.slug ? { row: start.rows[0] } : {});
  const { row, change, target }: Choice = view.data ?? initial();
  const show = (input: Choice) => view.run({ input });

  const back = () => {
    if (target) return show({ row, change: true });
    if (change && start.project) return show({ row });
    if (row && !start.slug) return show({});
    close();
  };

  const first = start.rows[0];
  if (!first) return null;
  const title = target ? "Review" : moveTitle;
  const body = () => {
    if (!row) {
      return (
        <>
          <h2 className={heading}>
            {start.rows.length} {start.rows.length === 1 ? "mission" : "missions"}
          </h2>
          <div className={group}>
            {start.rows.map((one) => (
              <Line
                key={one.mission}
                mark={<CircleDot className={icon} />}
                name={one.mission.replace("/", " / ")}
                choose={() => show({ row: one, change: !start.project })}
              />
            ))}
          </div>
        </>
      );
    }
    if (target) return <Review key={target.profile} row={row} target={target} />;
    if (change) {
      return (
        <>
          <h2 className={heading}>Change Lead</h2>
          <div className={group}>
            {row.choices.map((one) => (
              <Login
                key={one.profile}
                row={row}
                login={one}
                choose={() => show({ row, change: true, target: one })}
              />
            ))}
          </div>
        </>
      );
    }
    return <Parts row={row} change={() => show({ row, change: true })} />;
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[90dvh] overflow-y-auto bg-background sm:max-w-lg"
      >
        <div
          key={title + String(row?.mission) + change}
          ref={(node) => {
            if (node) {
              node.parentElement?.scrollTo(0, 0);
              node.querySelector("h2")?.focus({ preventScroll: true });
            }
          }}
        >
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Button size="icon" variant="ghost" aria-label="Back" onClick={back}>
                <ArrowLeft />
              </Button>
              <DialogTitle
                tabIndex={-1}
                className="text-xl font-semibold tracking-tight outline-none"
              >
                {title}
              </DialogTitle>
            </div>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
          </div>
          <div className={group}>
            {row ? (
              <Line mark={<CircleDot className={icon} />} name={row.mission.replace("/", " / ")} />
            ) : start.project ? (
              <Line mark={<Folder className={icon} />} name={start.project} />
            ) : (
              <Login row={first} login={first.current} />
            )}
          </div>
          <div className="mt-4">{body()}</div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
