import { operation } from "@tinkered/core";
import { useRun } from "@tinkered/react";
import {
  ArrowLeft,
  Box,
  Check,
  CircleAlert,
  CircleDot,
  Folder,
  HardDrive,
  Laptop,
  Wrench,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { defaults, machines, project, serviceChoices, work, type Account } from "./one-fixtures";
import type { Panel, Pick } from "./one-missions";
import { Vendor } from "./one-service";

type Part = keyof typeof defaults | "account";

type Selection = { part?: Part; target?: string; complete?: boolean };

export const selection = operation({
  label: "accounts.preview.selection",
  run: (_, { input }: { input: Selection }) => input,
});

const labels = {
  lead: "Lead",
  doer: "Doer",
  machine: "Machine",
  git: "GitHub",
  cloud: "Cloudflare",
  account: "Account",
};

const icon = "size-5 shrink-0 text-muted-foreground";

const group = "divide-y overflow-hidden rounded-xl border bg-card";

const heading = "mt-5 mb-2 text-sm font-medium text-muted-foreground";

function Line({
  mark,
  name,
  detail,
  value,
  tone,
  choose,
  only,
}: {
  mark: ReactNode;
  name: string;
  detail?: string;
  value?: string;
  tone?: string;
  choose?: () => void;
  only?: boolean;
}) {
  const style = "flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-sm";
  const content = (
    <>
      <span className="size-5 shrink-0" aria-hidden>
        {mark}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">
          {name}
          {only && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">only here</span>
          )}
        </span>
        {detail && <span className="wrap-anywhere text-xs text-muted-foreground">{detail}</span>}
      </span>
      {value && (
        <span className={"shrink-0 text-right tabular-nums " + (tone ?? "text-muted-foreground")}>
          {value}
        </span>
      )}
    </>
  );
  return choose ? (
    <button
      type="button"
      className={style + " cursor-pointer hover:bg-muted/60 focus-visible:inset-ring-1"}
      onClick={choose}
    >
      {content}
    </button>
  ) : (
    <div className={style}>{content}</div>
  );
}

function Login({
  account,
  part,
  choose,
  only,
}: {
  account: Account;
  part?: Part;
  choose?: () => void;
  only?: boolean;
}) {
  const { vendor, name, left, service, issue } = account;
  const label = () => {
    if (!part) return vendor;
    if (service) return labels[part];
    return labels[part] + " · " + vendor;
  };
  const model = () => {
    if (!part || service || part === "account") return "";
    if (vendor === "Claude") return part === "lead" ? "Opus 5.6" : "Sonnet 5.6";
    return part === "lead" ? "GPT-6.3 Astra" : "GPT-6.2 Sol";
  };

  const amount = () => issue || service || (left == null ? "Not known" : left + "% left");
  const tone = () =>
    issue
      ? "text-signal-text"
      : left != null && left < 25
        ? "text-working"
        : "text-muted-foreground";
  return (
    <Line
      mark={<Vendor name={vendor} />}
      name={label()}
      detail={[name, model()].filter(Boolean).join(" · ")}
      value={amount()}
      tone={tone()}
      only={only}
      choose={choose}
    />
  );
}

function Parts({
  accounts,
  subject,
  select,
  data,
}: {
  accounts: Account[];
  subject: string;
  select: (part: Part) => void;
  data: boolean;
}) {
  const use = work.find((one) => one.name === subject) ?? defaults;
  const action = (part: keyof typeof defaults) => {
    if (use === defaults && !work.some((one) => one[part] === defaults[part])) return;
    return () => select(part);
  };
  const login = (part: "lead" | "doer" | "git" | "cloud") => {
    const account = accounts.find((one) => one.key === use[part]);
    return (
      account && (
        <Login
          account={account}
          part={part}
          only={use[part] !== defaults[part]}
          choose={action(part)}
        />
      )
    );
  };
  return (
    <div className={group}>
      {login("lead")}
      {login("doer")}
      <Line
        mark={<Laptop className={icon} />}
        name="Machine"
        detail={use.machine}
        value="Reachable"
        choose={action("machine")}
      />
      {login("git")}
      {login("cloud")}
      {data && <Line mark={<Box className={icon} />} name="Postgres" value="Holds data" />}
      <Line mark={<Wrench className={icon} />} name="Tools" value="Git, Bun" />
    </div>
  );
}

function Checks({
  machine,
  data,
  running,
  failed,
  changesMachine,
}: {
  machine: string;
  data: boolean;
  running: boolean;
  failed: boolean;
  changesMachine: boolean;
}) {
  const mark = <Check className={icon} />;
  const stays = () => {
    if (!data) return null;
    if (!changesMachine) {
      return <Line mark={<Box className={icon} />} name="Postgres and data" value="Stay on Loft" />;
    }
    return (
      <Line
        mark={<HardDrive className={icon} />}
        name="Postgres data"
        detail="Stays on Loft"
        value="You move it"
        tone="text-working"
      />
    );
  };
  return (
    <>
      <h2 className={heading}>Checks on {machine}</h2>
      <div className={group}>
        <Line mark={mark} name="Machine" value="Reachable" />
        <Line mark={mark} name="Sign-ins" value="Ready" />
        <Line mark={mark} name="Room" value="Enough" />
        <Line
          mark={failed ? <CircleAlert className="size-5 text-signal-text" /> : mark}
          name="Tools"
          value={failed ? "Bun missing" : "Git, Bun"}
          tone={failed ? "text-signal-text" : undefined}
        />
        <Line mark={mark} name="Unsaved work" value="None" />
        {stays()}
        {running && (
          <Line mark={<CircleDot className={icon} />} name="Lead" value="After this turn" />
        )}
      </div>
    </>
  );
}

type Destination = { name: string; account?: Account };

function Review({
  part,
  target,
  source,
  data,
  running,
  removing,
  confirm,
}: {
  part: Part;
  target: Destination;
  source?: Account;
  data: boolean;
  running: boolean;
  removing?: boolean;
  confirm: () => void;
}) {
  const machine = part === "machine" ? target.name : defaults.machine;
  const failed = machine === "Cabin";
  const change = (account: Account) => <Login account={account} part={part} />;
  const before = source ? (
    <span>
      {source.vendor} · {source.name}
    </span>
  ) : (
    defaults.machine
  );
  return (
    <>
      <h2 className={heading}>From {before}</h2>
      <div className={group}>
        {target.account ? (
          change(target.account)
        ) : (
          <Line mark={<Laptop className={icon} />} name="Machine" value={machine} />
        )}
      </div>
      <Checks
        machine={machine}
        data={data}
        running={running}
        failed={failed}
        changesMachine={part === "machine"}
      />
      <Button
        className="mt-4 w-full"
        variant={removing ? "danger" : "primary"}
        disabled={failed}
        onClick={confirm}
      >
        {removing ? "Move and remove" : "Move"}
      </Button>
    </>
  );
}

function Places({
  part,
  source,
  choices,
  choose,
}: {
  part: Part;
  source?: Account;
  choices: Account[];
  choose: (key: string) => void;
}) {
  const title = part === "account" ? "Move missions to" : "Change " + labels[part];
  return (
    <>
      <h2 className={heading}>{title}</h2>
      <div className={group}>
        {part === "machine"
          ? machines
              .filter((name) => name !== defaults.machine)
              .map((name) => (
                <Line
                  key={name}
                  mark={<Laptop className={icon} />}
                  name={name}
                  value="Reachable"
                  choose={() => choose(name)}
                />
              ))
          : choices.map((account) => (
              <Login key={account.key} account={account} choose={() => choose(account.key)} />
            ))}
      </div>
      {source && (
        <p className="sr-only">
          From {source.vendor}, {source.name}
        </p>
      )}
    </>
  );
}

export function Move({ panel, accounts, pick }: { panel: Panel; accounts: Account[]; pick: Pick }) {
  const view = useRun(selection);
  const state = view.data;
  const subject = panel.subject ?? project;
  const from = accounts.find((one) => one.key === panel.key);
  const current = work.find((one) => one.name === subject);
  const parts = current ?? defaults;
  const selected = () => (from ? ("account" as const) : state?.part);
  const part = selected();
  const source = () =>
    from ?? accounts.find((one) => part && part !== "account" && one.key === parts[part]);
  const account = source();

  const selectedWork = () => {
    if (current) return [current];
    if (!from) {
      if (!part || part === "account") return work;
      return work.filter((one) => one[part] === defaults[part]);
    }
    return work.filter((one) => [one.lead, one.doer, one.git, one.cloud].includes(from.key));
  };
  const rows = selectedWork();
  const count = rows.length === 1 ? "1 mission" : rows.length + " missions";
  const data = rows.some((one) => one.data);
  const running = rows.some((one) => one.running);
  const choices = () => {
    if (panel.choices) return panel.choices;
    const allowed = (one: Account) => {
      if (one.key === account?.key || one.issue || panel.pending.has(one.key)) return false;
      return account?.service ? one.vendor === account.vendor : !one.service;
    };
    return [...accounts, ...serviceChoices].filter(allowed);
  };

  const available = choices();
  const destination = () => {
    const key = state?.target;
    if (!key) return;
    if (part === "machine") return { name: key };
    const account = available.find((one) => one.key === key);
    return account ? { name: account.name, account } : undefined;
  };
  const target = destination();
  const show = (input: Selection) => view.run({ input });
  const close = () => pick("Cancel", from);
  const confirm = () => {
    if (!from) return show({ part, target: state?.target, complete: true });
    pick(panel.removing ? "Remove" : "Move", from, state?.target);
  };
  const affected = () => {
    if (current) return null;
    return (
      <>
        <h2 className={heading}>{count}</h2>
        <div className={group}>
          {rows.map((one) => (
            <Line
              key={one.name}
              mark={<CircleDot className={icon} />}
              name={project + " / " + one.name}
            />
          ))}
        </div>
      </>
    );
  };

  const body = () => {
    if (!part) {
      return (
        <>
          <Parts
            accounts={accounts}
            subject={subject}
            data={data}
            select={(part) => show({ part })}
          />
          {affected()}
        </>
      );
    }
    if (state?.complete) {
      return (
        <div className={group}>
          <Line
            mark={<Check className={icon} />}
            name={running ? "Moving after this turn" : "Moving"}
            value={target?.name}
          />
          <Button className="m-3" onClick={() => show({ part, target: state.target })}>
            Undo
          </Button>
        </div>
      );
    }
    if (target) {
      return (
        <Review
          part={part}
          target={target}
          source={account}
          data={data}
          running={running}
          removing={panel.removing}
          confirm={confirm}
        />
      );
    }
    return (
      <>
        {affected()}
        <Places
          part={part}
          source={account}
          choices={available}
          choose={(key) => show({ part, target: key })}
        />
      </>
    );
  };
  const back = () => {
    if (state?.complete) return close();
    if (state?.target) return show({ part });
    if (part && !from) return show({});
    close();
  };
  const context = () => {
    if (target && !current) {
      return (
        <Line
          mark={<Folder className={icon} />}
          name={project}
          detail={rows.map((one) => one.name).join(", ")}
          value={count}
        />
      );
    }
    if (from) return <Login account={from} />;
    return (
      <Line
        mark={current ? <CircleDot className={icon} /> : <Folder className={icon} />}
        name={current ? project + " / " + subject : project}
      />
    );
  };
  const title = () => (state?.complete ? "Move" : target ? "Review" : "Move");
  return (
    <div
      key={title() + part}
      ref={(node) => {
        if (!node) return;
        node.querySelector("h1")?.focus({ preventScroll: true });
        node.closest(".overflow-y-auto")?.scrollTo(0, 0);
      }}
    >
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Button size="icon" variant="ghost" aria-label="Back" onClick={back}>
            <ArrowLeft />
          </Button>
          <h1 tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
            {title()}
          </h1>
        </div>
        <Button variant="ghost" onClick={close}>
          {state?.complete ? "Done" : "Cancel"}
        </Button>
      </div>
      <div className={group}>{context()}</div>
      <div className="mt-4">{body()}</div>
    </div>
  );
}
