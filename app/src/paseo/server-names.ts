import { resource } from "@tinkered/core";

type Directory = {
  home: string;
  mission?: string;
  servers: readonly { server: string; name: string }[];
};

/** Compare visible names, never infer ownership from them. Keep the original ids for actions. */
export const serverNames = resource({
  label: "accounts.serverNames",
  factory: () => {
    const words = { home: "This server", mission: "Mission's Paseo", linked: "Linked server" };
    const self = {
      side: (local: boolean, qualifier?: string, mission = false) => {
        const place = local ? words.home : mission ? "" : words.linked;
        return [place, mission && words.mission, qualifier].filter(Boolean).join(" · ");
      },
      role: (names: readonly string[], name: string, local: boolean, mission = false) => {
        const word = name.trim().toLowerCase();
        if (!word || names.filter((one) => one.trim().toLowerCase() === word).length < 2) return "";
        const detail = self.side(local, undefined, mission);
        return word === detail.toLowerCase() ? "" : detail;
      },
      detail: (book: Directory | undefined, server: string, name: string) => {
        if (!book || !server || (!book.home && server !== book.mission)) return "";
        return self.role(
          book.servers.map((one) => one.name),
          name,
          server === book.home,
          server === book.mission,
        );
      },
      label: (book: Directory | undefined, server: string, name: string) => {
        const role = self.detail(book, server, name);
        return role ? name + " · " + role : name;
      },
      // GitHub uses an empty server id for home.
      github: (
        places: readonly { serverName: string }[],
        one: { server: string; serverName: string },
      ) =>
        self.role(
          places.map((place) => place.serverName),
          one.serverName,
          one.server === "",
        ),
      linked: (home: string, hosts: readonly { label?: string | null }[], name: string) =>
        self.role([home, ...hosts.map((one) => one.label ?? "")], name, false),
    };
    return self;
  },
});
