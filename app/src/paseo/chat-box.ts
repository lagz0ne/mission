import { resource } from "@tinkered/core";
import type { z } from "zod/mini";

import { chatListed } from "./chat-listed";
import { chatPlace } from "./chat-place";
import { pictures, type Picture } from "./feed";
import { homes } from "./homes";
import { drafts } from "./outbox";
import { messageFiles, upload, type MessageFile } from "./send-files";
import { nextProfiles, type selection } from "./tune";

/** What a chat's box holds: its words, its pictures, its files and the profile picked for its next message. */
type Box = {
  text: string;
  images: readonly Picture[];
  files: readonly MessageFile[];
  profile?: z.infer<typeof selection>;
};

/**
 * Keeps one box for each server of an agent's id. The cells of a box go by the id: when it means another server's agent
 * now (`homes`), the box of the one before is put away and the other one's comes back. An agent that moved to another
 * server is the same one: its box goes with it.
 */
export const chatBoxes = resource({
  label: "paseo.chat.boxes",
  depends: {
    homes: homes.controller,
    drafts: drafts.controller,
    pictures: pictures.controller,
    files: messageFiles.controller,
    profiles: nextProfiles.controller,
    listed: chatListed,
    place: chatPlace,
    upload,
  },
  factory: ({ homes, drafts, pictures, files, profiles, listed, place, upload }, { defer }) => {
    const away = new Map<string, Box>();
    let before = homes.get();

    const take = (agent: string): Box => {
      const words = new Map(drafts.get());
      const text = words.get(agent)?.().text ?? "";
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
      return { text, images, files: mine, profile };
    };

    const put = (agent: string, { text, images, files: mine, profile }: Box) => {
      if (text) drafts.set(new Map([...drafts.get(), [agent, () => ({ text })]]));
      if (images.length) pictures.update((all) => ({ ...all, [agent]: images }));
      if (profile) profiles.set({ ...profiles.get(), [agent]: profile });
      for (const one of mine) {
        files.set(one);
        const { id, server } = one;
        if (one.stand === "going") upload.run({ input: { agent, id, server } });
      }
    };

    const swap = (agent: string, from: string, to: string) => {
      // the same agent, by another way
      if (place({ agent, server: from }) === place({ agent, server: to })) return;

      // a box put away for this server means two agents of the id, also when the other's row is gone by now
      const key = JSON.stringify([to, agent]);
      const back = away.get(key);
      if (!back && !listed({ agent, server: from })) return;

      away.set(JSON.stringify([from, agent]), take(agent));
      if (!back) return;

      away.delete(key);
      put(agent, back);
    };

    const look = () => {
      const was = new Map(Object.entries(before));
      const now = new Map(Object.entries(homes.get()));
      before = homes.get();
      for (const agent of new Set([...was.keys(), ...now.keys()])) {
        const [from, to] = [was.get(agent) ?? "", now.get(agent) ?? ""];
        if (from !== to) swap(agent, from, to);
      }
    };
    defer(homes.watch(look));
    return "kept";
  },
});
