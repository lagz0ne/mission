import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { chatPlace } from "./chat-place";
import { pictures, type Picture } from "./feed";
import { homes } from "./homes";
import { drafts, type Draft } from "./outbox";
import { messageFiles, upload, type MessageFile } from "./send-files";
import { nextProfiles, type selection } from "./tune";

export const draftKey = "mission.chat-drafts";

// Same [server, agent] key as a box put away in this tab. No attachment names or contents.
const kept = z.tuple([z.string(), z.object({ text: z.string(), dropped: z.boolean() })]);

/** What a chat's box holds: its words, its pictures, its files and the profile picked for its next message. */
type Box = {
  draft: Draft;
  images: readonly Picture[];
  files: readonly MessageFile[];
  profile?: z.infer<typeof selection>;
};

/**
 * A box belongs to one server and agent. A missing row can mean a server is offline or still loading.
 * Even if the agent really moved, keep the box where the person wrote it.
 */
export const chatBoxes = resource({
  label: "paseo.chat.boxes",
  depends: {
    homes: homes.controller,
    drafts: drafts.controller,
    pictures: pictures.controller,
    files: messageFiles.controller,
    profiles: nextProfiles.controller,
    place: chatPlace,
    upload,
  },
  factory: ({ homes, drafts, pictures, files, profiles, place, upload }, { defer }) => {
    const away = new Map<string, Box>();
    const unopened = new Map<string, Draft>();
    // A first open by id alone can precede both lists. Only that address owns [null, agent].
    const waiting = new Set<string>();
    let before = homes.get();

    const take = (agent: string): Box => {
      const words = new Map(drafts.get());
      const { text, dropped } = words.get(agent)?.() ?? { text: "" };
      words.delete(agent);
      drafts.set(words);

      const { [agent]: images = [], ...otherImages } = pictures.get();
      pictures.set(otherImages);

      // a file on its way comes to a row that is gone, and goes up again as its box comes back
      const mine = files
        .where({ agent })
        .get()
        .filter((one) => !one.message);
      for (const { id } of mine) files.delete({ agent, id });

      const { [agent]: profile, ...otherPicks } = profiles.get();
      profiles.set(otherPicks);
      return { draft: { text, dropped }, images, files: mine, profile };
    };

    const prepend = (agent: string, earlier: Draft) => {
      if (!earlier.text && !earlier.dropped) return;
      const now = drafts.get().get(agent)?.();
      const text = [earlier.text, now?.text].filter(Boolean).join("\n");
      const joined = { ...now, text, dropped: earlier.dropped || now?.dropped };
      drafts.set(new Map([...drafts.get(), [agent, () => joined]]));
    };

    const put = (agent: string, { draft, images, files: mine, profile }: Box) => {
      prepend(agent, draft);
      if (images.length) {
        pictures.update((all) => ({ ...all, [agent]: [...images, ...(all[agent] ?? [])] }));
      }
      if (profile) profiles.set({ [agent]: profile, ...profiles.get() });
      for (const one of mine) {
        files.set(one);
        const { id, server } = one;
        if (one.stand === "going") upload.run({ input: { agent, id, server } });
      }
    };

    const occupied = (agent: string) =>
      drafts.get().has(agent) ||
      Object.hasOwn(pictures.get(), agent) ||
      Object.hasOwn(profiles.get(), agent) ||
      [...files.get()].some((file) => file.agent === agent && !file.message);

    const bringBack = (agent: string, key: string) => {
      const back = away.get(key);
      if (!back) return;
      away.delete(key);
      put(agent, back);
    };

    const swap = (agent: string, from: string | null, to: string) => {
      // Two routes confirmed to reach the same server share one box.
      if (from !== null && place({ agent, server: from }) === place({ agent, server: to })) return;
      if (occupied(agent)) away.set(JSON.stringify([from, agent]), take(agent));
      bringBack(agent, JSON.stringify([to, agent]));
    };

    const look = () => {
      const was = new Map(Object.entries(before));
      const now = new Map(Object.entries(homes.get()));
      before = homes.get();
      for (const agent of new Set([...was.keys(), ...now.keys()])) {
        const [from, to] = [was.get(agent) ?? "", now.get(agent) ?? ""];
        if (from !== to && !waiting.has(agent)) swap(agent, from, to);
      }
    };
    defer(homes.watch(look));

    // Like pending sends, save only on pagehide. Consume the snapshot once so clearing
    // or sending needs no storage write, even if the next write fails.
    const restore = () => {
      const raw = sessionStorage.getItem(draftKey);
      if (!raw) return;
      sessionStorage.removeItem(draftKey);

      const entries: unknown = JSON.parse(raw);
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        const row = kept.safeParse(entry);
        if (row.success) unopened.set(...row.data);
      }
    };
    const snapshot = () => {
      const rows = new Map(unopened);
      // A reminder already shown is not itself an attachment on the next reload.
      for (const [key, box] of away) {
        const dropped = !!(box.images.length || box.files.length);
        if (box.draft.text || dropped) rows.set(key, { text: box.draft.text, dropped });
      }

      const attached = new Set(
        [...files.get()].filter((one) => !one.message).map((one) => one.agent),
      );
      for (const [agent, images] of Object.entries(pictures.get())) {
        if (images.length) attached.add(agent);
      }

      const words = drafts.get();
      const servers = new Map(Object.entries(homes.get()));
      const owner = (agent: string) => (waiting.has(agent) ? null : (servers.get(agent) ?? ""));
      const keep = (agent: string) => {
        const { text = "", reading } = words.get(agent)?.() ?? {};
        const dropped = !!reading || attached.has(agent);
        if (!text && !dropped) return;
        const key = JSON.stringify([owner(agent), agent]);
        rows.set(key, { text, dropped });
      };
      new Set([...words.keys(), ...attached]).forEach(keep);
      return rows;
    };
    const save = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      const rows = snapshot();
      try {
        if (rows.size) sessionStorage.setItem(draftKey, JSON.stringify([...rows]));
        else sessionStorage.removeItem(draftKey);
      } catch {
        // Storage can be full or blocked.
      }
    };

    if (typeof window !== "undefined") {
      try {
        restore();
      } catch {
        // A blocked or unreadable store leaves the boxes usable.
      }
      // Run before the tab's pagehide listener closes its scope.
      window.addEventListener("pagehide", save, true);
      defer(() => window.removeEventListener("pagehide", save, true));
    }

    const open = (agent: string, server: string | null) => {
      const key = JSON.stringify([server, agent]);
      bringBack(agent, key);

      const draft = unopened.get(key);
      if (!draft) return;
      unopened.delete(key);
      prepend(agent, draft);
    };

    // Bind a new box in place on the first listing. A different, explicit address
    // must leave that box behind, even when its agent has the same id.
    return (agent: string, server: string | null, byId = false) => {
      if (byId) {
        if (server === null && !occupied(agent)) waiting.add(agent);
        open(agent, null);
        if (server === null) return;
        waiting.delete(agent);
      } else if (waiting.delete(agent)) {
        swap(agent, null, server ?? "");
      }
      open(agent, server);
    };
  },
});
