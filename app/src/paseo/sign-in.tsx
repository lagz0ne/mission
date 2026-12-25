import { useNavigate, useParams } from "@tanstack/react-router";
import { useRun } from "@tinkered/react";
import { KeyRound, LogIn } from "lucide-react";
import type { ReactNode } from "react";

import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import type { Login, LoginPlace } from "./account-contract";
import { watchLogins } from "./account-logins";
import type { Profile, ProfileTokenSaved } from "./contract";
import { saveToken, signInProfile } from "./profiles";

// The forms of this server's profiles that Engines > Accounts reuses: sign one in, keep a token for one. A new account
// is added by Accounts > Add an account (account-add.tsx).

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

/** The token's field for a profile of this server; Claude's can be made in a terminal first. */
export function TokenFields({ profile, base }: { profile: Profile; base: "claude" | "codex" }) {
  const { hint, holder } = tokenWords[base];
  return (
    <TokenForm
      id={profile.id}
      label={profile.label}
      hint={hint}
      holder={holder}
      done="Saved. It stays in this profile's folder."
    >
      {base === "claude" ? <MakeToken profile={profile} /> : null}
    </TokenForm>
  );
}

/**
 * The same field for a token on a linked server, by the server's name. A new token gives the login a new key, so the
 * page moves to the address of the profile, which stays: as the form opens (a page starts anew at a new address), or
 * as it is sent where the form is always there (inline). Once saved it reads the logins every 5 s: when that server
 * goes back to another login, "Saved" goes, and the server's row says it.
 */
export function FarToken({
  login,
  place,
  inline = false,
}: {
  login: Login;
  place: LoginPlace;
  inline?: boolean;
}) {
  const { server, provider, serverName, other } = place;
  const at = useParams({ strict: false }).login;
  const navigate = useNavigate();

  const steady = `${server}/${provider}`;
  const move = () => {
    if (at !== login.key || at === steady) return;

    void navigate({ to: "/accounts/$login", params: { login: steady }, replace: true });
  };
  return (
    <div
      data-token={provider}
      className="text-xs"
      ref={(box) => {
        if (box && !inline) move();
      }}
      onSubmitCapture={move}
    >
      <TokenForm
        id={provider}
        server={server}
        label={`${login.name} on ${serverName}`}
        hint={`A long-term token from claude setup-token. Paste it here; it stays in ${serverName}'s Paseo config.`}
        holder={tokenWords.claude.holder}
        done={other ? "" : `Saved on ${serverName}.`}
      />
    </div>
  );
}

/** Reads the logins every 5 s while it shows, one read at a time. */
function Watch() {
  const read = useRun(watchLogins);
  return (
    <span
      hidden
      ref={(node) => {
        if (!node) return;
        const timer = setInterval(() => {
          if (!document.hidden) read.run({ input: {} });
        }, 5000);
        return () => clearInterval(timer);
      }}
    />
  );
}

/** A token's field and its button: saved on submit, then cleared from the page. */
function TokenForm({
  id,
  server,
  label,
  hint,
  holder,
  done,
  children,
}: {
  id: string;
  server?: string;
  label: string;
  hint: string;
  holder: string;
  /** what it says once saved; "" says nothing */
  done: string;
  children?: ReactNode;
}) {
  const save = useRun(saveToken);
  return (
    <form
      aria-label={`Token for ${label}`}
      className="flex flex-col gap-2 pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const token = new FormData(form).get("token");
        void save
          .runAsync({ input: { id, server, token: typeof token === "string" ? token : "" } })
          .then((said) => said.kind === "saved" && form.reset());
      }}
    >
      <p className="text-muted-foreground">{hint}</p>
      <div className="flex gap-2 max-sm:flex-col">
        <Input
          name="token"
          type="password"
          required
          aria-label="Token"
          placeholder={holder}
          autoComplete="off"
          spellCheck={false}
          className="sm:flex-1"
        />
        <span className="flex flex-wrap justify-end gap-2">
          {children}
          <Button type="submit" variant="primary" disabled={save.status === "pending"}>
            {save.status === "pending" ? <Spinner /> : null}
            Save token
          </Button>
        </span>
      </div>
      <TokenSaid said={save.data} done={done} />
      {server !== undefined && save.data?.kind === "saved" ? <Watch /> : null}
    </form>
  );
}

/** What saving said: kept, or why not. */
function TokenSaid({ said, done }: { said: ProfileTokenSaved | undefined; done: string }) {
  if (said === undefined) return null;

  if (said.kind === "saved") {
    return done ? (
      <p role="status" className="text-muted-foreground">
        {done}
      </p>
    ) : null;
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
