import { Link, useRouter } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, File, Folder as FolderIcon, WrapText } from "lucide-react";
import { Fragment } from "react";

import { Markdown } from "@/components/markdown";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TopBar } from "@/shell/top-bar";

import { bridge } from "./bridge";
import type { FileRead } from "./contract";
import { filesKit, folders, openFile, shownFiles, type Entry, type Folder } from "./files";
import { hostViews } from "./hosts";
import { Heading } from "./screens";

// A workspace's files (files.ts): a folder's folders and files, one a tap away; a file's text, as Paseo reads it. A
// workspace on another host has `host` in the search (its server id): its own page lists it (host-screen.tsx).

/** How long a file is, as a person reads it. */
function Size({ size }: { size: number }) {
  return <>{size < 1024 ? `${size} B` : `${Math.ceil(size / 1024)} KB`}</>;
}

/** The workspace's name, then each folder on the way to `path`, each a link; the last one plain. */
function Crumbs({
  host,
  space,
  name,
  path,
}: {
  host: string;
  space: string;
  name: string;
  path: string;
}) {
  const parts = path ? path.split("/") : [];
  return (
    <Heading>
      <Link
        to="/workspaces/$space/files"
        params={{ space }}
        search={{ path: "", host }}
        className="truncate font-normal text-muted-foreground hover:text-foreground"
      >
        {name || "Files"}
      </Link>
      {parts.map((part, at) => (
        <Fragment key={parts.slice(0, at + 1).join("/")}>
          <span className="text-muted-foreground">/</span>
          {at === parts.length - 1 ? (
            <span className="truncate">{part}</span>
          ) : (
            <Link
              to="/workspaces/$space/files"
              params={{ space }}
              search={{ path: parts.slice(0, at + 1).join("/"), host }}
              className="truncate font-normal text-muted-foreground hover:text-foreground"
            >
              {part}
            </Link>
          )}
        </Fragment>
      ))}
    </Heading>
  );
}

/** A workspace's folder: its folders first, then its files; a folder opens here, a file opens whole. */
export function FilesScreen({ space, path, host }: { space: string; path: string; host: string }) {
  const here = [...useData(bridge.live.workspaces.where({}))].find((one) => one.id === space);
  const there = useData(hostViews)[host]?.workspaces.find((one) => one.id === space);
  const workspace = host ? there : here;
  return (
    <>
      <TopBar>
        <Crumbs host={host} space={space} name={workspace?.name ?? ""} path={path} />
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto pb-6" data-files={path}>
        {workspace ? (
          <FolderRows host={host} space={space} dir={workspace.dir} path={path} />
        ) : null}
      </div>
    </>
  );
}

/** The folder's entries, read as it shows. */
function FolderRows({
  host,
  space,
  dir,
  path,
}: {
  host: string;
  space: string;
  dir: string;
  path: string;
}) {
  const kit = useResource(filesKit);
  const folder = useData(folders.of({ host, dir, path }));
  return (
    <div ref={kit.folder(host, dir, path)}>
      {folder ? <Listed space={space} folder={folder} /> : null}
    </div>
  );
}

/** The folder as read: a spinner while it reads the first time, why it was not read, its entries, or that it has none. */
function Listed({ space, folder }: { space: string; folder: Folder }) {
  if (folder.state === "reading" && !folder.entries.length) {
    return <Spinner className="mx-6 mt-4 size-4 max-sm:mx-4" />;
  }

  if (folder.state === "read" && !folder.entries.length) {
    return (
      <p className="px-6 py-8 text-sm text-muted-foreground max-sm:px-4">This folder is empty.</p>
    );
  }

  return (
    <>
      {" "}
      {folder.state === "failed" ? (
        <Alert className="mx-6 mt-4 w-auto max-sm:mx-4" role="alert">
          <AlertDescription>
            {folder.entries.length ? "Stale · " : ""}
            {folder.error}
          </AlertDescription>
        </Alert>
      ) : null}{" "}
      {folder.entries.length ? (
        <ul className="divide-y border-y bg-card">
          {folder.entries.map((one) => (
            <li key={one.path} data-entry={one.path}>
              <EntryLink host={folder.host} space={space} entry={one} />
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** One entry: a folder opens in the list, a file whole. */
function EntryLink({ host, space, entry }: { host: string; space: string; entry: Entry }) {
  const folder = entry.kind === "directory";
  return (
    <Link
      to={folder ? "/workspaces/$space/files" : "/workspaces/$space/file"}
      params={{ space }}
      search={{ path: entry.path, host }}
      className="flex items-center gap-3 px-6 py-2 hover:bg-muted max-sm:px-4"
    >
      {folder ? (
        <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
      ) : (
        <File className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 truncate font-mono text-sm">{entry.name}</span>
      {folder ? null : (
        <span className="font-mono text-xs text-muted-foreground">
          <Size size={entry.size} />
        </span>
      )}
    </Link>
  );
}

/**
 * One file whole: its text, or what it is when it is not shown; `line` marked (0: none). Opened full from a chat's side
 * panel (file-panel.tsx), `back` is that chat's place and `agent` its agent: Back, or Esc, goes there with the panel
 * open again at the same line (the human, 12-22: "there's no way to go back from being fullscreen").
 */
export function FileScreen({
  space,
  path,
  host,
  line,
  back,
  agent,
}: {
  space: string;
  path: string;
  host: string;
  line: number;
  back?: string | undefined;
  agent?: string | undefined;
}) {
  const here = [...useData(bridge.live.workspaces.where({}))].find((one) => one.id === space);
  const there = useData(hostViews)[host]?.workspaces.find((one) => one.id === space);
  const workspace = host ? there : here;
  return (
    <>
      <TopBar back={!(back && agent)}>
        <FileBack back={back} agent={agent} space={space} host={host} path={path} line={line} />
        <Crumbs host={host} space={space} name={workspace?.name ?? ""} path={path} />
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto" data-file={path}>
        {workspace ? <FileBody host={host} dir={workspace.dir} path={path} line={line} /> : null}
      </div>
    </>
  );
}

/** The full page's Back, and Esc, when it was opened from a chat: the chat it was opened from, its file panel open again at the same line. */
function FileBack({
  back,
  agent,
  space,
  host,
  path,
  line,
}: {
  back?: string | undefined;
  agent?: string | undefined;
  space: string;
  host: string;
  path: string;
  line: number;
}) {
  const router = useRouter();
  const open = useRun(openFile);
  // opened anywhere else (the files' own list), there is no chat to go back to
  if (!back || !agent) return null;

  // back as the browser's Back goes, the chat's scroll kept; a page opened on its own (a new tab) has no entry before
  // it, and goes to the chat in its place: never a new entry, so Back then Esc does not loop
  const goBack = () => {
    if (router.history.canGoBack()) router.history.back();
    else void router.navigate({ href: back, replace: true });

    void open.run({ input: { agent, space, host, path, line } });
  };

  return (
    <button
      type="button"
      data-file-back
      onClick={goBack}
      ref={() => {
        // Esc: back to the chat, as the panel's own Esc shuts it; a key a field or a dialog took stays there
        const onKey = (event: KeyboardEvent) => {
          const plain = !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey);
          if (event.key !== "Escape" || event.defaultPrevented || event.repeat || !plain) return;

          event.preventDefault();
          goBack();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }}
      className={`${buttonVariants({ variant: "ghost", size: "sm" })} mr-1 -ml-2 self-center`}
    >
      <ArrowLeft />
      Back
    </button>
  );
}

/**
 * A workspace's file by the workspace's id (on `host`, else this daemon's), with `line` marked (0: none); a spinner
 * while the workspace is not known yet. The side panel over a chat shows it (file-panel.tsx).
 */
export function WorkspaceFile({
  space,
  host,
  path,
  line,
}: {
  space: string;
  host: string;
  path: string;
  line: number;
}) {
  const here = [...useData(bridge.live.workspaces.where({}))].find((one) => one.id === space);
  const there = useData(hostViews)[host]?.workspaces.find((one) => one.id === space);
  const workspace = host ? there : here;
  return workspace ? (
    <FileBody host={host} dir={workspace.dir} path={path} line={line} />
  ) : (
    <Spinner className="mx-6 mt-4 size-4 max-sm:mx-4" />
  );
}

/** The file as read: its text, or why it does not show; `line` marked (0: none). */
export function FileBody({
  host,
  dir,
  path,
  line = 0,
}: {
  host: string;
  dir: string;
  path: string;
  line?: number;
}) {
  const kit = useResource(filesKit);
  const shown = useData(shownFiles.of({ host, dir, path }));
  return (
    <div ref={kit.file(host, dir, path)}>
      {shown?.stale ? (
        <p role="alert" className="px-4 py-2 text-sm">
          Stale · {shown.stale}
        </p>
      ) : null}
      {shown ? (
        <Content read={shown.read} line={line} path={path} />
      ) : (
        <Spinner className="mx-6 mt-4 size-4 max-sm:mx-4" />
      )}
    </div>
  );
}

/** A file's text, or why it does not show; `line` marked (0: none). */
function Content({ read, line, path }: { read: FileRead; line: number; path: string }) {
  return read.kind === "text" ? (
    <TextFile key={line} text={read.text} line={line} path={path} />
  ) : (
    <p
      role={read.kind === "failed" ? "alert" : undefined}
      className="px-6 py-8 text-sm text-muted-foreground max-sm:px-4"
    >
      <Said read={read} />
    </p>
  );
}

/** Where the Wrap choice is kept, "off" or "on": each person's own, in their browser. */
export const wrapKey = "mission.file.wrap";

/** A choice in the file's bar: a check box that looks like a toggle button. */
const choice =
  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[0.8rem] font-medium text-muted-foreground select-none hover:bg-muted hover:text-foreground has-checked:bg-muted has-checked:text-foreground has-focus-visible:inset-ring has-focus-visible:inset-ring-current [&_svg]:size-3.5";

/**
 * A file's text as Paseo's file pane shows it (getpaseo/paseo, file-panels): a Markdown file rendered (its Preview),
 * Source a tap away, and its source when a line is named; long lines wrap, Wrap a tap away and kept. The choices are
 * the bar's own check boxes, and CSS shows what they pick: a new line to mark (its key) starts them again.
 */
function TextFile({ text, line, path }: { text: string; line: number; path: string }) {
  const markdown = /\.(md|markdown|mdx)$/i.test(path);
  // storage a browser blocks throws: wrap stays on
  let wraps = true;
  try {
    wraps = globalThis.localStorage?.getItem(wrapKey) !== "off";
  } catch {
    wraps = true;
  }

  return (
    // as wide as its widest line while Wrap is off: the bar, kept at the left, stays in view as the lines scroll
    <div className="group/file min-w-full has-[[data-file-wrap]_input:not(:checked)]:w-max">
      <div
        data-file-bar
        className="sticky top-0 left-0 z-10 flex items-center gap-1 border-b bg-background/95 px-3 py-1 backdrop-blur max-sm:px-2"
      >
        {markdown ? (
          <div role="radiogroup" aria-label="Show" className="mr-2 flex gap-1">
            <label data-file-view="rendered" className={choice}>
              <input
                type="radio"
                name={`view ${path}`}
                defaultChecked={!line}
                className="sr-only"
              />
              Rendered
            </label>
            <label data-file-view="source" className={choice}>
              <input
                type="radio"
                name={`view ${path}`}
                defaultChecked={Boolean(line)}
                className="sr-only"
              />
              Source
            </label>
          </div>
        ) : null}
        <label
          data-file-wrap
          className={`${choice} group-has-[[data-file-view=rendered]_input:checked]/file:hidden`}
        >
          <input
            type="checkbox"
            defaultChecked={wraps}
            onChange={(event) => {
              try {
                globalThis.localStorage?.setItem(
                  wrapKey,
                  event.currentTarget.checked ? "on" : "off",
                );
              } catch {
                // blocked storage: the choice holds for this view only
              }
            }}
            className="sr-only"
          />
          <WrapText />
          Wrap
        </label>
      </div>
      {markdown ? (
        <div
          data-file-doc
          className="mx-auto max-w-3xl px-6 py-4 group-has-[[data-file-view=source]_input:checked]/file:hidden max-sm:px-4 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:mt-2 [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:border-b [&_h2]:pb-1 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:text-lg [&_h3]:font-semibold [&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:font-semibold [&_hr]:my-4 [&_ol]:my-2 [&_table]:my-3 [&_table]:block [&_table]:overflow-x-auto [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:my-2"
        >
          <Markdown>{text}</Markdown>
        </div>
      ) : null}
      <Lines text={text} line={line} doc={markdown} />
    </div>
  );
}

/**
 * A file's text by its lines, as Paseo's file pane shows a line an agent named: that one marked, scrolled to. Each
 * line's number is in its gutter (CSS, out of the text a copy takes), at the top of its row as the line wraps.
 */
function Lines({ text, line, doc }: { text: string; line: number; doc: boolean }) {
  const kit = useResource(filesKit);
  const rows = text.split("\n");
  const gutter = rows.length < 1000 ? "before:w-[4ch]" : "before:w-[7ch]";
  return (
    <pre
      data-file-lines
      className={`py-4 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] group-has-[[data-file-wrap]_input:not(:checked)]/file:min-w-max group-has-[[data-file-wrap]_input:not(:checked)]/file:whitespace-pre ${doc ? "group-has-[[data-file-view=rendered]_input:checked]/file:hidden" : ""}`}
    >
      {rows.map((words, at) => (
        <span
          key={at}
          data-line={at + 1}
          data-marked={at + 1 === line ? "" : undefined}
          ref={at + 1 === line ? kit.mark : undefined}
          className={`flex min-h-5 pr-6 before:shrink-0 before:pr-3 before:text-right before:text-muted-foreground/60 before:content-[attr(data-line)] before:select-none data-marked:bg-amber-500/15 data-marked:shadow-[inset_2px_0_0_var(--color-amber-500)] max-sm:pr-4 ${gutter}`}
        >
          <span className="min-w-0 flex-1">{words}</span>
        </span>
      ))}
    </pre>
  );
}

/** Why a file does not show: what it is, how long, or what went wrong. */
function Said({ read }: { read: Exclude<FileRead, { kind: "text" }> }) {
  switch (read.kind) {
    case "bytes":
      return (
        <>
          A {read.mime} file of <Size size={read.size} />: not shown here.
        </>
      );
    case "large":
      return (
        <>
          <Size size={read.size} />: too long to show here.
        </>
      );
    case "failed":
      return read.error;
  }
}
