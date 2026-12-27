import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, Check, ChevronRight, Folder, Plus } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Loading } from "@/shell/loading";

import { cloudAction, cloudBook } from "./cloudflare";
import type { CloudBook, CloudRow } from "./cloudflare-contract";
import { ages, serviceMinute, ServiceWord } from "./one-read";
import { Column, group, link, title, Row, RowButton, RowEnd, RowText } from "./one-row";
import { Service, Vendor } from "./one-service";

const mark = <span aria-hidden="true" className="w-5 shrink-0" />;
const quiet = "text-xs text-muted-foreground";

const line =
  "flex w-full min-h-14 items-center gap-3 px-4 py-2 text-left text-sm hover:bg-muted/60";

const arrow = <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;

function Status({ row, detail = false }: { row: CloudRow; detail?: boolean }) {
  return (
    <RowEnd width="shrink-0">
      <span className={row.works ? "" : "text-signal-text"}>
        <ServiceWord
          word={row.works ? "Works" : "New key needed"}
          expires={row.expires}
          layout={detail ? "detail" : "list"}
        />
      </span>
    </RowEnd>
  );
}

function Checked({ row, detail = false }: { row: CloudRow; detail?: boolean }) {
  const { each, ago } = useResource(ages);
  const domains = row.accounts.flatMap((a) => a.domains);
  const more = domains.length > 1 ? " +" + (domains.length - 1) : "";
  const first = domains[0] ?? row.issue;
  return (
    <span
      ref={(node) => {
        if (!node) return;
        return each(() => {
          const age = ago(row.checked, Date.now());
          node.textContent = detail
            ? "Checked " + age
            : [first + more, age].filter(Boolean).join(" · ");
        });
      }}
    />
  );
}

export function CloudRows() {
  const book = useData(cloudBook);
  return (
    <section>
      <h2 className="px-4 pt-3 pb-1">
        <Service name="Cloudflare" />
      </h2>
      <div className="divide-y">
        {book?.error ? (
          <p role="status" className="px-4 py-2 text-sm">
            {book.error}
          </p>
        ) : null}
        {book?.keys.map((row) => (
          <Row
            key={row.id}
            link={{ to: "/accounts/$login", params: { login: "cloudflare:" + row.id } }}
            mark={mark}
          >
            <RowText name={row.name} detail={<Checked row={row} />} />
            <Status row={row} />
          </Row>
        ))}
        <Sheet>
          <SheetTrigger disabled={!book || Boolean(book.error)} className={line}>
            <Plus className="size-5 text-muted-foreground" />
            <RowText
              name={
                <>
                  Add an account<span className="sr-only"> for Cloudflare</span>
                </>
              }
            />
            {arrow}
          </SheetTrigger>
          <Panel title="Add a Cloudflare account">
            <KeyForm />
          </Panel>
        </Sheet>
      </div>
    </section>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SheetContent className="overflow-y-auto p-4 data-[side=right]:w-full data-[side=right]:sm:max-w-none data-[side=right]:lg:w-[30rem]">
      <SheetTitle className="pr-9 font-semibold wrap-anywhere">{title}</SheetTitle>
      {children}
    </SheetContent>
  );
}

type Purpose =
  | { mode: "key"; id?: string | undefined }
  | { mode: "remove"; id: string; projects: string[] }
  | { mode: "pick"; project: string };

function Submit({
  purpose,
  children,
  label,
}: {
  purpose: Purpose;
  children: ReactNode;
  label: string;
}) {
  const send = useRun(cloudAction);
  const close = useRef<HTMLButtonElement>(null);
  const go = useNavigate();
  const submit = (form: HTMLFormElement) => {
    if (purpose.mode === "key") {
      return send.runAsync({ input: { action: "paste", form, id: purpose.id } });
    }
    if (purpose.mode === "remove") {
      return send.runAsync({
        input: { action: "remove", id: purpose.id, projects: purpose.projects },
      });
    }

    const chosen = new FormData(form).get("pick");
    if (typeof chosen !== "string") return Promise.resolve("Choose a key or None.");
    const [keyId, accountId] = chosen.split("/");
    const pick = keyId && accountId ? { keyId, accountId } : null;
    return send.runAsync({ input: { action: "pick", project: purpose.project, pick } });
  };
  return (
    <form
      className="flex flex-1 flex-col gap-4"
      method="post"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget).then((error) => {
          if (error) return;
          close.current?.click();
          if (purpose.mode === "remove") void go({ to: "/accounts" });
        });
      }}
    >
      {children}
      {send.data ? (
        <p role="alert" className="text-destructive">
          {send.data}
        </p>
      ) : null}
      <SheetClose ref={close} type="button" hidden>
        Close
      </SheetClose>
      <Button
        type="submit"
        variant={purpose.mode === "remove" ? "danger" : "primary"}
        className="mt-auto min-h-10"
        disabled={send.isPending}
      >
        {send.isPending ? "Working…" : label}
      </Button>
    </form>
  );
}

function KeyForm({ row }: { row?: CloudRow }) {
  return (
    <Submit purpose={{ mode: "key", id: row?.id }} label="Check and save">
      <label className="space-y-1.5 font-medium">
        Name
        <Input
          className="mt-1.5 h-11"
          required
          name="name"
          maxLength={80}
          defaultValue={row?.name}
        />
      </label>
      <div>
        <label className="font-medium">
          API token
          <input
            className="mt-1.5 block h-11 w-full rounded-lg border px-3 text-base"
            type="password"
            name="token"
            autoComplete="new-password"
            required
          />
        </label>
        <p className={"mt-1.5 " + quiet}>
          Paste a scoped API token from Cloudflare. The Global API Key won’t work.
        </p>
      </div>
      <label className="flex min-h-9 items-center gap-2">
        <input type="checkbox" name="owned" className="size-4" defaultChecked={row?.owned} />
        This is an account-owned token
      </label>
      <label className="font-medium">
        Account ID
        <Input className="mt-1.5 h-11" name="accountId" defaultValue={row?.accountId} />
        <span className={"mt-1.5 block font-normal " + quiet}>
          Needed for account-owned tokens or tunnels without domains.
        </span>
      </label>
      <p className={quiet}>
        “Works” means the key is active. This check doesn’t test write access.
      </p>
      <p className={quiet}>
        Saved on this machine only.{" "}
        {row
          ? "Projects keep their choice if the new key can still see their account."
          : "Choose a project after saving."}
      </p>
    </Submit>
  );
}

const unavailable = "Not available for now";

function Choices({
  project,
  book,
  missing,
}: {
  project: string;
  book: CloudBook;
  missing: CloudRow | undefined;
}) {
  const pick = book.projects[project];
  useData(serviceMinute);
  const now = Date.now();
  const disabled = (key: CloudRow) => !key.works || (key.expires ?? Infinity) <= now;

  const tick = <Check aria-hidden="true" className="invisible size-4 peer-checked:visible" />;
  return (
    <Submit purpose={{ mode: "pick", project }} label="Save">
      <p>Agents of this project can use the key for everything it may do at Cloudflare.</p>
      <div className={group}>
        <label className={line + " cursor-pointer focus-within:bg-muted"}>
          <input
            required
            className="peer sr-only"
            type="radio"
            name="pick"
            value=""
            defaultChecked={!pick}
          />
          <RowText name="None" />
          {tick}
        </label>
        {missing ? (
          <label className={line}>
            <input className="peer sr-only" type="radio" name="pick" disabled defaultChecked />
            <RowText name={missing.name} detail={unavailable} />
            {tick}
          </label>
        ) : null}
        {book.keys.map((key) =>
          key.accounts.length ? (
            key.accounts.map((account) => (
              <label
                key={key.id + account.id}
                className={line + " cursor-pointer focus-within:bg-muted"}
              >
                <input
                  className="peer sr-only"
                  type="radio"
                  name="pick"
                  value={key.id + "/" + account.id}
                  disabled={disabled(key)}
                  defaultChecked={key.id === pick?.keyId && account.id === pick.accountId}
                />
                <RowText
                  name={
                    key.name +
                    (key.accounts.length > 1 || key === missing ? " · " + account.name : "")
                  }
                  detail={account.domains.join(", ") || account.name}
                />
                {disabled(key) ? <Status row={key} /> : null}
                {tick}
              </label>
            ))
          ) : key === missing ? null : (
            <Row key={key.id}>
              <RowText name={key.name} detail={key.issue} />
            </Row>
          ),
        )}
      </div>
      <p className={quiet}>
        On this machine, agents can run <code>mission cloudflare run -- cf tunnels list</code>.
      </p>
    </Submit>
  );
}

export function CloudProject({ project, used = false }: { project: string; used?: boolean }) {
  const book = useData(cloudBook);
  const head = (
    <h3 className="flex min-w-0 flex-1 items-center gap-3 text-base font-medium wrap-anywhere">
      <Folder className="size-5 shrink-0" />
      {project}
    </h3>
  );
  if (!book?.keys.length) return <div className={line + " min-h-12"}>{head}</div>;

  const pick = book.projects[project];
  const key = book.keys.find((k) => k.id === pick?.keyId);
  const account = key?.accounts.find((a) => a.id === pick?.accountId);
  const summary = () => {
    if (!key) return null;
    const detail = account
      ? [account.name, account.domains.join(", ")].filter(Boolean).join(" · ")
      : unavailable;
    if (used) return <RowText name={project} detail={detail} />;
    const label =
      account && key.accounts.length === 1
        ? key.name
        : key.name + " · " + (account?.name ?? unavailable);
    return (
      <RowEnd width="max-w-[55%]" className="wrap-anywhere">
        {label}
      </RowEnd>
    );
  };

  return (
    <Sheet>
      <SheetTrigger className={line} aria-label={"Cloudflare for " + project}>
        {used ? null : head}
        {summary()}
        {arrow}
      </SheetTrigger>
      <Panel title={"Cloudflare for " + project}>
        <Choices book={book} project={project} missing={account ? undefined : key} />
      </Panel>
    </Sheet>
  );
}

function Manage({ row, projects }: { row: CloudRow; projects: string[] }) {
  const check = useRun(cloudAction);
  return (
    <>
      <div className={group}>
        <Row mark={<Vendor name="Cloudflare" />}>
          <RowText name="Cloudflare" detail={<Checked row={row} detail />} />
          <Status row={row} detail />
        </Row>
        <RowButton
          mark={mark}
          disabled={check.isPending}
          onClick={() => check.run({ input: { action: "check", id: row.id } })}
        >
          <RowText name={check.isPending ? "Checking…" : "Check again"} />
        </RowButton>
        <Sheet>
          <SheetTrigger className={line}>
            {mark}
            <RowText name="Replace key" />
            {arrow}
          </SheetTrigger>
          <Panel title={"Replace key for " + row.name}>
            <KeyForm row={row} />
          </Panel>
        </Sheet>
      </div>
      {row.lostProjects ? (
        <p role="status" className="mt-3 text-sm wrap-anywhere">
          Key replaced. Account choice cleared for {row.lostProjects.join(", ")}.
        </p>
      ) : null}
      {check.data ? <p role="alert">{check.data}</p> : null}
      <h2 className="mt-5 mb-3 text-base font-semibold">Domains</h2>
      <div className={group}>
        {row.issue ? (
          <p role="status" className="px-4 py-3 text-sm">
            {row.issue}
          </p>
        ) : null}
        {row.accounts.map((a) =>
          a.domains.length ? (
            a.domains.map((domain) => (
              <Row key={domain}>
                <RowText name={domain} detail={a.name} />
              </Row>
            ))
          ) : (
            <Row key={a.id}>
              <RowText name={a.name} detail="Can read tunnels" />
            </Row>
          ),
        )}
      </div>
      <h2 className="mt-5 mb-3 text-base font-semibold">Used by</h2>
      <div className={group}>
        {projects.length ? (
          projects.map((project) => <CloudProject key={project} project={project} used />)
        ) : (
          <Row>No projects</Row>
        )}
      </div>
      <div className={group + " mt-5"}>
        <Sheet>
          <SheetTrigger className={line + " text-destructive"}>
            <RowText name="Remove" />
            {arrow}
          </SheetTrigger>
          <Panel title={"Remove " + row.name + "?"}>
            <Submit purpose={{ mode: "remove", id: row.id, projects }} label="Remove key">
              {projects.length ? <p>This clears the choice for {projects.join(", ")}.</p> : null}
              <p>This deletes the key on this machine. Revoke it separately at Cloudflare.</p>
            </Submit>
          </Panel>
        </Sheet>
      </div>
    </>
  );
}

export function CloudAccount({ id }: { id: string }) {
  const book = useData(cloudBook);
  const row = book?.keys.find((k) => k.id === id);
  const projects = Object.entries(book ? book.projects : {})
    .filter(([, pick]) => pick.keyId === id)
    .map(([project]) => project);
  return (
    <Column>
      <div className="mb-4 flex items-center gap-2">
        <Link to="/accounts" className={link} aria-label="Back to accounts">
          <ArrowLeft className="size-5" />
        </Link>
        <h1 className={title + " min-w-0 wrap-anywhere"}>{row ? row.name : "Cloudflare"}</h1>
      </div>
      {row ? (
        <Manage row={row} projects={projects} />
      ) : book ? (
        <p role="status">{book.error || "No such account."}</p>
      ) : (
        <Loading label="Loading account…" />
      )}
    </Column>
  );
}
