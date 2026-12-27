import { data, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { pairing, type Pairing } from "./account-contract";
import { readLogins, loginBook } from "./account-logins";
import { bridge } from "./bridge";
import { readProfiles } from "./profiles";

type Request = z.infer<typeof pairing>;
type Target = Pick<Request, "id" | "server">;

export type Panel = {
  email?: string;
  sharing?: string;
  phase: Pairing["phase"];
  message: string;
  ready?: boolean;
  device?: boolean;
  filled?: boolean;
};

const key = "accounts.pendingSignIn";
const getting: Panel = { phase: "waiting", message: "Getting the link…" };
export const pairPanel = data<Panel | null>({ label: "accounts.pair.panel", initial: null });

/** Only the handle survives a reload. No link or code in a cell, component prop, route or storage. */
export const signInDialog = resource({
  label: "accounts.pair.dialog",
  depends: {
    panel: pairPanel.controller,
    pair: bridge.api["profiles.pair"],
    readProfiles,
    readLogins,
    book: loginBook.controller,
  },
  factory: ({ panel, pair, readProfiles, readLogins, book }, { defer }) => {
    let target: Target | undefined;
    let label = "";
    let machine = "";
    let attempt = "",
      url = "",
      device = "",
      draft = "";
    let generation = 0,
      revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      generation++;
      clearTimeout(timer);
      attempt = url = device = draft = "";
      revision = 0;
      sessionStorage.removeItem(key);
    };
    defer(() => {
      generation++;
      clearTimeout(timer);
    });
    const cancel = (input: Target, handle: string) =>
      void pair
        .run({ input: { ...input, action: "cancel", attempt: handle } })
        .catch(() => undefined);

    const remember = (answer: Pairing) => {
      attempt = answer.attempt ?? attempt;
      sessionStorage.setItem(key, JSON.stringify({ ...target, attempt, action: "resume" }));
      url = answer.url ?? "";
      device = answer.code ?? "";

      if ((answer.revision ?? 0) >= revision) {
        revision = answer.revision ?? revision;
        draft = answer.draft ?? draft;
      }
    };
    const keepRetry = (answer: Pairing) => {
      if (answer.sharing) remember(answer);
    };
    const show = (answer: Pairing) => {
      if (answer.phase === "unconfirmed") {
        draft = "";
        remember(answer);
        panel.set({ phase: answer.phase, message: answer.message });
        return;
      }
      if (answer.phase !== "waiting") {
        clear();
        keepRetry(answer);
        panel.set({
          phase: answer.phase,
          message: answer.message,
          email: answer.email,
          sharing: answer.sharing,
        });
        if (answer.phase === "finished") {
          void readProfiles.run({ input: {} });
          void readLogins.run({ input: { overview: true } });
        }
        return;
      }
      remember(answer);

      const current = panel.get();
      if (current?.message !== answer.message || !!current.ready !== !!url) {
        panel.set({
          phase: "waiting",
          message: answer.message,
          ready: !!url,
          device: !!device,
          filled: !!draft.trim(),
        });
      }
      timer = setTimeout(() => void request("poll"), url ? 750 : 400);
    };

    const request = async (action: Request["action"], value?: string) => {
      if (!target) return;
      clearTimeout(timer);
      const turn = ++generation;
      const input = { ...target, action, attempt, value };
      const answer = await pair.run({ input }).catch(() => undefined);

      if (turn !== generation) {
        const abandoned = () => {
          if (!answer?.attempt) return;
          const same = target?.id === input.id && target.server === input.server;
          // Reopening the same profile can share the server's pending start.
          if (same && (!attempt || attempt === answer.attempt)) return;
          cancel(input, answer.attempt);
        };
        if (action === "start") abandoned();
        return;
      }
      if (!answer) {
        if (attempt) {
          timer = setTimeout(() => void request("resume"), 1500);
          return;
        }
        show({ phase: "failed", message: "Couldn’t start sign-in." });
        return;
      }
      show(answer);
    };
    const start = (next: Target, name = "", where = "") => {
      label = name;
      machine = where;

      clear();
      target = next;
      panel.set(getting);
      void request("start");
    };
    return {
      start,
      current: () => ({ ...target, label, machine }),
      place: (server: string, id: string) => {
        const read = book.get();
        start({ id, server: read.kind === "read" && read.home === server ? undefined : server });
      },
      resume: () => {
        if (panel.get()) return;
        const text = sessionStorage.getItem(key);
        if (!text) return;
        try {
          const saved = pairing.parse(JSON.parse(text));
          target = { id: saved.id, server: saved.server };
          attempt = saved.attempt;
          panel.set(getting);
          void request("resume");
        } catch {
          clear();
        }
      },
      close: () => {
        if (target && attempt) cancel(target, attempt);
        target = undefined;
        clear();
        panel.set(null);
      },
      share: () => {
        panel.set({ phase: "waiting", message: "Sharing…" });
        void request("share");
      },
      check: () => {
        panel.set({ phase: "waiting", message: "Checking sign-in…" });
        void request("check");
      },
      retry: () => {
        if (target) start(target, label, machine);
      },
      link: () => url,
      device: () => device,
      draft: () => draft,
      edit: (value: string) => {
        draft = value;
        const current = panel.get();
        const filled = !!draft.trim();
        if (current && current.filled !== filled) panel.set({ ...current, filled });
        if (target) {
          void pair
            .run({ input: { ...target, attempt, action: "draft", value, revision: ++revision } })
            .catch(() => undefined);
        }
      },
      finish: (shown: string) => {
        const code = shown.trim();
        if (!code) return;
        draft = url = "";
        panel.set({ phase: "waiting", message: "Checking sign-in…" });
        void request("finish", code);
      },
    };
  },
});
