import { useData, useRun } from "@tinkered/react";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { projectList } from "./project-list";
import { makeProject, ways } from "./projects";

// The New mission dialog's new project, folded until asked for (src/board/projects.ts): its name, how its folder comes
// (a new folder, a GitHub clone, one already here) and where. Made, the mission's project picks it.

/** Each way, in words. */
const said = {
  folder: "New folder",
  clone: "Clone from GitHub",
  existing: "Folder on this machine",
} as const;

export function NewProject() {
  const list = useData(projectList);
  const make = useRun(makeProject);

  const done = make.data;
  return (
    <details className="group/new rounded-md border" data-new-project>
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform group-open/new:rotate-90" />
        New project…
      </summary>
      <form
        aria-label="New project"
        className="group/np flex flex-col gap-3 border-t px-3 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const [name = "", how = "", where = "", repo = ""] = ["name", "how", "where", "repo"].map((key) =>
            String(form.get(key) ?? ""),
          );
          const way = ways.find((one) => one === how) ?? "folder";
          make.run({ input: { name: name.trim(), how: way, where, repo } });
        }}
      >
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          <legend className="sr-only">How its folder comes</legend>
          {ways.map((one) => (
            <label key={one} className="flex min-h-10 items-center gap-2">
              <input type="radio" name="how" value={one} defaultChecked={one === "folder"} className="accent-primary" />
              {said[one]}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Name
          <Input
            name="name"
            required
            pattern="[a-z0-9][a-z0-9._\-]{0,63}"
            placeholder="short-name"
            autoComplete="off"
            autoCapitalize="none"
          />
        </label>
        <label className="hidden flex-col gap-1 text-xs text-muted-foreground group-has-[[value=clone]:checked]/np:flex">
          Repo
          <Input name="repo" placeholder="owner/repo or a git URL" autoComplete="off" autoCapitalize="none" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="group-has-[[value=existing]:checked]/np:hidden">In the folder</span>
          <span className="hidden group-has-[[value=existing]:checked]/np:inline">The folder</span>
          <Input
            key={list.parent}
            name="where"
            required
            defaultValue={list.parent}
            placeholder="/path/to/folder"
            autoComplete="off"
            autoCapitalize="none"
          />
        </label>
        {done?.kind === "made" ? (
          <p role="status" className="text-xs text-muted-foreground">
            {done.name} is a project, in {done.dir}.
          </p>
        ) : null}
        {done?.kind === "failed" ? (
          <p role="alert" className="text-xs text-destructive">
            {done.error}
          </p>
        ) : null}
        {done?.kind === "refused" ? (
          <p role="alert" className="text-xs text-destructive">
            Paseo has it in {done.dir}, but Mission did not take it: {done.why}
          </p>
        ) : null}
        <Button type="submit" variant="plain" className="self-start" disabled={make.status === "pending"}>
          {make.status === "pending" ? <Spinner /> : null}
          Make project
        </Button>
      </form>
    </details>
  );
}
