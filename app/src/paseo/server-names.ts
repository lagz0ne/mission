import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Host } from "./hosts";

type Place = { server: string; name: string; targetDescription?: string };
type Directory = { home: string; mission?: string; servers: readonly Place[] };

// Only a short display name. Paseo descriptions can also be URLs, addresses or socket paths.
export const targetName = z.catch(
  z.string().check(z.trim(), z.regex(/^(?!localhost$)[\p{L}][\p{L}\p{N} -]{0,31}$/iu)),
  "",
);

/** Only for links of the same name and role. Prefer a distinct, safe description. */
const ending = operation({
  label: "accounts.serverNames.ending",
  run: (
    _,
    { input: { peers, server } }: { input: { peers: readonly Place[]; server: string } },
  ) => {
    if (peers.length < 2) return "";
    const targets = peers.map((one) => targetName.parse(one.targetDescription));
    const target = targets[peers.findIndex((one) => one.server === server)];
    if (
      target &&
      targets.filter((one) => one.toLowerCase() === target.toLowerCase()).length === 1
    ) {
      return target;
    }

    // Extend the old six-character ending just enough to separate matching tails.
    let size = 6;
    const others = peers.filter((one) => one.server !== server);
    while (
      size < server.length &&
      others.some((one) => one.server.slice(-size) === server.slice(-size))
    ) {
      size++;
    }
    return server.slice(-size);
  },
});

/** Compare visible names, never infer ownership from them. Keep the original ids for actions. */
export const serverNames = resource({
  label: "accounts.serverNames",
  depends: { ending },
  factory: ({ ending }) => {
    const words = { home: "This server", mission: "Mission's Paseo", linked: "Linked server" };
    const self = {
      side: (local: boolean, qualifier?: string, mission = false) => {
        const place = local ? words.home : mission ? "" : words.linked;
        return [place, mission && words.mission, qualifier].filter(Boolean).join(" · ");
      },
      ending,
      role: (book: Directory, server: string, name: string) => {
        const word = name.trim().toLowerCase();
        const same = book.servers.filter((one) => one.name.trim().toLowerCase() === word);
        if (!word || same.length < 2) return "";

        const peers = same.filter((one) => one.server !== book.home && one.server !== book.mission);
        const side = self.side(server === book.home, undefined, server === book.mission);
        const extra = peers.some((one) => one.server === server)
          ? ending.run({ input: { peers, server } })
          : "";
        return [word === side.toLowerCase() ? "" : side, extra].filter(Boolean).join(" · ");
      },
      detail: (book: Directory | undefined, server: string, name: string) => {
        if (!book || !server || (!book.home && server !== book.mission)) return "";
        return self.role(book, server, name);
      },
      label: (book: Directory | undefined, server: string, name: string) => {
        const role = self.detail(book, server, name);
        return role ? name + " · " + role : name;
      },
      // GitHub uses an empty server id for home.
      github: (
        places: readonly { server: string; serverName: string }[],
        one: { server: string; serverName: string },
      ) =>
        self.role(
          {
            home: "",
            servers: places.map(({ server, serverName }) => ({ server, name: serverName })),
          },
          one.server,
          one.serverName,
        ),
      hostName: (host: Host) =>
        host.label || targetName.parse(host.targetDescription) || words.linked,
      linked: (home: string, hosts: readonly Host[], host: Host) => {
        const servers = hosts.map((one) => ({
          server: one.serverId || one.registrationId,
          name: self.hostName(one),
          targetDescription: one.targetDescription,
        }));
        servers.push({ server: "", name: home, targetDescription: "" });
        return self.role(
          { home: "", servers },
          host.serverId || host.registrationId,
          self.hostName(host),
        );
      },
    };
    return self;
  },
});
