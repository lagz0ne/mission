import { useNavigate } from "@tanstack/react-router";
import { useRun } from "@tinkered/react";
import { KeyRound, LogIn } from "lucide-react";

import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import type { Profile, ProfileAdded, ProfileTokenSaved } from "./contract";
import { addProfile, saveToken, signInProfile } from "./profiles";

// The forms of this server's profiles that Engines > Accounts reuses: add one, sign one in, keep a token for one.

/** A profile on Claude or Codex by its name: its own folder, so it signs in apart from the others. */
export function AddProfile() {
  const add = useRun(addProfile);
  const said = add.data;
  return (
    <form
      aria-label="Add a profile"
      className="flex flex-col gap-2 px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const label = fields.get("label");
        void add
          .runAsync({
            input: {
              label: typeof label === "string" ? label : "",
              base: fields.get("base") === "codex" ? "codex" : "claude",
            },
          })
          .then((done) => done.kind === "added" && form.reset());
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
        <Input
          name="label"
          required
          aria-label="Profile name"
          placeholder="Name, such as Work"
          autoComplete="off"
          className="max-sm:col-span-2"
        />
        <select
          name="base"
          aria-label="Built on"
          defaultValue="claude"
          className="min-w-0 border bg-transparent"
        >
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
        </select>
        <Button type="submit" variant="primary" disabled={add.status === "pending"}>
          {add.status === "pending" ? <Spinner /> : null}
          Create
        </Button>
      </div>
      <AddSaid said={said} />
    </form>
  );
}

/** What adding said: where the new profile keeps its sign-in, or why it was not added. */
function AddSaid({ said }: { said: ProfileAdded | undefined }) {
  if (said === undefined) return null;

  if (said.kind === "added") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Added {said.id}. It keeps its sign-in in {said.folder}.
      </p>
    );
  }

  return (
    <p role="alert" className="text-xs text-destructive">
      {said.kind === "refused" ? said.why : `Could not add it: ${said.error}`}
    </p>
  );
}

/** Signs a Claude or Codex profile in: its CLI's login runs in a terminal of the app, which opens. */
export function SignIn({ profile }: { profile: Profile }) {
  const signIn = useRun(signInProfile);
  const navigate = useNavigate();
  const said = signIn.data;
  const why = said?.kind === "refused" ? said.why : said?.kind === "failed" ? said.error : "";
  return (
    <>
      <Tip label={`Sign in to ${profile.label}`}>
        <Button
          variant="plain"
          className="max-sm:px-2 max-sm:text-xs"
          aria-label={`Sign in to ${profile.label}`}
          disabled={signIn.status === "pending"}
          onClick={() =>
            void signIn.runAsync({ input: { id: profile.id } }).then((done) =>
              done.kind === "opened"
                ? navigate({
                    to: "/terminals/$terminal",
                    params: { terminal: done.terminal },
                    search: { space: "" },
                  })
                : undefined,
            )
          }
        >
          {signIn.status === "pending" ? <Spinner /> : <LogIn className="max-sm:hidden" />}
          {profile.signedIn === "yes" ? "Sign in again" : "Sign in"}
        </Button>
      </Tip>
      {why ? (
        <span role="alert" className="w-full text-xs text-destructive">
          {why}
        </span>
      ) : null}
    </>
  );
}

/** What each CLI's token is, and what one looks like. */
const tokenWords = {
  claude: {
    hint: "A long-term token from claude setup-token. Paste it here; it stays in this profile's folder.",
    holder: "sk-ant-oat01-…",
  },
  codex: {
    hint: "An OpenAI API key. Paste it here; Codex keeps it in this profile's folder.",
    holder: "sk-…",
  },
} as const;

/** The token's field: saved on submit, then cleared from the page; Claude's can be made in a terminal first. */
export function TokenFields({ profile, base }: { profile: Profile; base: "claude" | "codex" }) {
  const save = useRun(saveToken);
  return (
    <form
      aria-label={`Token for ${profile.label}`}
      className="flex flex-col gap-2 pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const token = new FormData(form).get("token");
        void save
          .runAsync({ input: { id: profile.id, token: typeof token === "string" ? token : "" } })
          .then((done) => done.kind === "saved" && form.reset());
      }}
    >
      <p className="text-muted-foreground">{tokenWords[base].hint}</p>
      <div className="flex gap-2 max-sm:flex-col">
        <Input
          name="token"
          type="password"
          required
          aria-label="Token"
          placeholder={tokenWords[base].holder}
          autoComplete="off"
          spellCheck={false}
          className="sm:flex-1"
        />
        <span className="flex flex-wrap justify-end gap-2">
          {base === "claude" ? <MakeToken profile={profile} /> : null}
          <Button type="submit" variant="primary" disabled={save.status === "pending"}>
            {save.status === "pending" ? <Spinner /> : null}
            Save token
          </Button>
        </span>
      </div>
      <TokenSaid said={save.data} />
    </form>
  );
}

/** What saving said: kept, or why not. */
function TokenSaid({ said }: { said: ProfileTokenSaved | undefined }) {
  if (said === undefined) return null;

  if (said.kind === "saved") {
    return (
      <p role="status" className="text-muted-foreground">
        Saved. It stays in this profile's folder.
      </p>
    );
  }

  return (
    <p role="alert" className="text-destructive">
      {said.kind === "refused" ? said.why : `Could not save it: ${said.error}`}
    </p>
  );
}

/** Makes a Claude token: claude setup-token runs in a terminal of the app, with the profile's folder, and opens. */
function MakeToken({ profile }: { profile: Profile }) {
  const make = useRun(signInProfile);
  const navigate = useNavigate();
  const said = make.data;
  const why = said?.kind === "refused" ? said.why : said?.kind === "failed" ? said.error : "";
  return (
    <>
      <Tip label={why || "Runs claude setup-token in a terminal"}>
        <Button
          type="button"
          variant="ghost"
          aria-label={`Make a token for ${profile.label}`}
          disabled={make.status === "pending"}
          onClick={() =>
            void make.runAsync({ input: { id: profile.id, how: "token" } }).then((done) =>
              done.kind === "opened"
                ? navigate({
                    to: "/terminals/$terminal",
                    params: { terminal: done.terminal },
                    search: { space: "" },
                  })
                : undefined,
            )
          }
        >
          {make.status === "pending" ? <Spinner /> : <KeyRound />}
          Make one
        </Button>
      </Tip>
      {why ? (
        <span role="alert" className="w-full text-destructive">
          {why}
        </span>
      ) : null}
    </>
  );
}
