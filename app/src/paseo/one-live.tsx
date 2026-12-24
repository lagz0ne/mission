import { useData } from "@tinkered/react";

import { loginBook } from "./account-logins";
import type { Account } from "./one-fixtures";
import { OnePlace } from "./one-place";
import { profileList } from "./profiles";

const vendors: Record<string, string> = { claude: "Claude", codex: "Codex" };

// Existing reads only. The sample build has no import of this adapter.
export function OneLive() {
  const book = useData(loginBook);
  const profiles = useData(profileList);
  if (book.kind === "loading" || profiles.state === "loading")
    return <p className="p-5">Loading accounts…</p>;
  if (book.kind === "failed" || profiles.state === "failed" || book.servers.every((m) => m.note))
    return <p className="p-5">Couldn’t read accounts.</p>;

  const unnamed = new Map<string, number>();
  const accounts: Account[] = book.logins.flatMap((login) => {
    let left = login.room.left;
    const places = login.places.map((place) => {
      const evidence = () => {
        const home = place.server === profiles.book?.server;
        const profile = home ? profiles.profiles.find((p) => p.id === place.provider) : undefined;
        const usage =
          profile?.usage ??
          profiles.hosts
            .find((h) => h.serverId === place.server)
            ?.accounts.find((a) => a.id === place.provider);
        return { profile, usage };
      };
      const { profile, usage } = evidence();
      const available = usage && !usage.note && Boolean(usage.plan || usage.windows.length);
      if (available && left === null) {
        const used = usage.windows.flatMap((w) =>
          w.usedPct === null || Date.parse(w.resetsAt) <= Date.now() ? [] : [w.usedPct],
        );
        if (used.length) left = Math.max(0, 100 - Math.max(...used));
      }
      const signed = () =>
        place.signedIn ??
        (profile?.signedIn === "no"
          ? false
          : profile?.signedIn === "yes" || available
            ? true
            : null);
      return { ...place, signed: signed() };
    });
    const proven = () =>
      login.kind !== "subscription" ||
      login.room.source === "usage" ||
      places.some((p) => p.signed || p.leads + p.chats || p.check?.ok);
    if (!proven()) return [];
    const rejected = login.room.failed?.why === "request failed: status 401";
    const signIn = rejected || places.some((p) => p.signed === false);
    const issue = () => {
      if (rejected) return "Token rejected";
      if (signIn) return "Signed out";
      if (login.room.failed || places.some((p) => p.check?.ok === false)) return "Check failed";
      if (places.every((p) => !p.enabled)) return "Off";
      if (places.some((p) => p.signed === null)) return "Sign-in unknown";
    };
    const identify = () => {
      const named =
        places.find((p) => p.signInLabel)?.signInLabel ??
        places.find((p) => p.profileLabel && p.profileLabel.toLowerCase() !== login.harness)
          ?.profileLabel;
      if (named) return named;
      const kind = login.kind === "token" ? "Token" : login.kind === "apikey" ? "Key" : "Account";
      const key = login.harness + "/" + kind;
      const number = (unnamed.get(key) ?? 0) + 1;
      unnamed.set(key, number);
      return kind + " " + number;
    };
    const work = places.flatMap((p) => p.work ?? []);
    return [
      {
        key: login.key,
        name: identify(),
        vendor: vendors[login.harness] ?? login.harness,
        missions: new Set(work.map((job) => job.mission).filter(Boolean)).size,
        otherWork: work.some((job) => !job.mission),
        left,
        issue: issue(),
      },
    ];
  });
  const tools = [...new Set(profiles.profiles.map((p) => vendors[p.base] ?? p.base))];
  return <OnePlace snapshot={{ accounts, tools }} />;
}
