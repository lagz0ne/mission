import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { File, Folder as FolderIcon } from "lucide-react";
import { Fragment } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { TopBar } from "@/shell/top-bar";

import { bridge } from "./bridge";
import type { FileRead } from "./contract";
import { filesKit, folders, shownFiles, type Entry, type Folder } from "./files";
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

  return folder.state === "failed" ? (
    <Alert className="mx-6 mt-4 w-auto max-sm:mx-4" role="alert">
      <AlertDescription>{folder.error}</AlertDescription>
    </Alert>
  ) : (
    <ul className="divide-y border-y bg-card">
      {folder.entries.map((one) => (
        <li key={one.path} data-entry={one.path}>
          <EntryLink host={folder.host} space={space} entry={one} />
        </li>
      ))}
    </ul>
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

/** One file whole: its text, or what it is when it is not shown; `line` marked (0: none). */
export function FileScreen({
  space,
  path,
  host,
  line,
}: {
  space: string;
  path: string;
  host: string;
  line: number;
}) {
  const here = [...useData(bridge.live.workspaces.where({}))].find((one) => one.id === space);
  const there = useData(hostViews)[host]?.workspaces.find((one) => one.id === space);
  const workspace = host ? there : here;
  return (
    <>
      <TopBar>
        <Crumbs host={host} space={space} name={workspace?.name ?? ""} path={path} />
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto" data-file={path}>
        {workspace ? <FileBody host={host} dir={workspace.dir} path={path} line={line} /> : null}
      </div>
    </>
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
  const read = useData(shownFiles.of({ host, dir, path }))?.read;
  return (
    <div ref={kit.file(host, dir, path)}>
      {read ? (
        <Content read={read} line={line} />
      ) : (
        <Spinner className="mx-6 mt-4 size-4 max-sm:mx-4" />
      )}
    </div>
  );
}

/** A file's text, or why it does not show. A line to mark: each line its own row, that one marked and in view. */
function Content({ read, line }: { read: FileRead; line: number }) {
  if (read.kind === "text" && line) return <Marked text={read.text} line={line} />;

  return read.kind === "text" ? (
    <pre className="min-w-max px-6 py-4 font-mono text-xs leading-5 max-sm:px-4">{read.text}</pre>
  ) : (
    <p
      role={read.kind === "failed" ? "alert" : undefined}
      className="px-6 py-8 text-sm text-muted-foreground max-sm:px-4"
    >
      <Said read={read} />
    </p>
  );
}

/** A file's text by its lines, as Paseo's file pane shows a line an agent named: that one marked, scrolled to. */
function Marked({ text, line }: { text: string; line: number }) {
  const kit = useResource(filesKit);
  return (
    <pre className="min-w-max py-4 font-mono text-xs leading-5">
      {text.split("\n").map((words, at) => (
        <span
          key={at}
          data-line={at + 1}
          data-marked={at + 1 === line ? "" : undefined}
          ref={at + 1 === line ? kit.mark : undefined}
          className="block min-h-5 px-6 data-marked:bg-amber-500/15 data-marked:shadow-[inset_2px_0_0_var(--color-amber-500)] max-sm:px-4"
        >
          {words}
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
