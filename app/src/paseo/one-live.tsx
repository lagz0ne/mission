import { useData } from "@tinkered/react";

import { loginBook } from "./account-logins";
import { enginesDefaults } from "./engines";
import { harnessRows, harnessError } from "./harness";
import { OnePlace, ReadState } from "./one-place";
import { profileList } from "./profiles";

// Only subscribe to the route's existing reads. The fixture client has no import of this adapter.
export function OneLive() {
  const book = useData(loginBook);
  const profiles = useData(profileList);
  const engines = useData(enginesDefaults);
  const tools = useData(harnessRows);
  const stale = useData(harnessError);

  if (book.kind === "failed" || profiles.state === "failed") return <ReadState failed />;
  if (
    book.kind === "loading" ||
    profiles.state === "loading" ||
    engines.kind === "loading" ||
    tools.kind === "loading"
  ) {
    return <ReadState />;
  }

  if (book.servers.every((m) => m.note)) return <ReadState failed />;

  const inventory = () => {
    const machines = [...book.servers];
    for (const host of tools.kind === "read" ? tools.offline : []) {
      const found = machines.findIndex((one) => one.server === host.server);
      const away = { ...host, note: "Unreachable" };
      if (found < 0) machines.push(away);
      else machines[found] = away;
    }
    return machines;
  };

  const logins = book.logins.map((login) => {
    let room = login.room;
    const places = login.places.map((place) => {
      const evidence = () => {
        const home = place.server === profiles.book?.server;
        const profile = home ? profiles.profiles.find((p) => p.id === place.provider) : undefined;
        const usage =
          profile?.usage ??
          profiles.hosts
            .find((h) => h.serverId === place.server)
            ?.accounts.find((a) => a.id === place.provider);
        return { usage, profile };
      };

      const { usage, profile } = evidence();
      const available = usage && !usage.note && Boolean(usage.plan || usage.windows.length);
      // Provider-specific usage is safe even without an open agent. Do not infer another profile's identity.
      if (available && room.left === null) {
        const window = usage.windows
          .filter((w) => w.usedPct !== null && !(Date.parse(w.resetsAt) <= Date.now()))
          .sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
        if (window?.usedPct != null) {
          room = {
            ...room,
            left: Math.max(0, 100 - window.usedPct),
            at: "",
            source: "usage",
            resetsAt: window.resetsAt,
          };
        }
      }
      const signed = () =>
        place.signedIn ??
        (profile?.signedIn === "no"
          ? false
          : profile?.signedIn === "yes" || available
            ? true
            : null);
      return { ...place, signedIn: signed() };
    });
    return { ...login, places, room };
  });

  const extra = () => ({
    tools: tools.kind === "read" ? tools.harnesses.map((h) => h.label) : [],
    settings: engines.kind === "read" ? engines : undefined,
    partial:
      Boolean(stale) || tools.kind === "failed" || engines.kind === "failed" || !profiles.book,
  });
  return (
    <OnePlace
      snapshot={{
        logins,
        machines: inventory(),
        ...extra(),
      }}
    />
  );
}
