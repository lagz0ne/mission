import { data, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { humanMessageId } from "@/paseo/contract";

import { leg, type Leg, type Mission } from "./contract";

export type AskOf = {
  project: string;
  slug: string;
  leg: string;
  since: string;
  answered?: string;
};

/** A delivery belongs to one asking of one leg. Once noted, retry only the lead, with the original message id. */
const delivery = z.object({
  key: z.string(),
  asked: z.optional(leg),
  text: z.string(),
  id: z.optional(humanMessageId),
  noted: z.boolean(),
  /** The row is gone but the tell may have landed: retry keeps its message id. */
  retry: z.optional(z.boolean()),
  draft: z.optional(z.string()),
});

type Delivery = z.infer<typeof delivery>;

export type Unsent = Delivery & {
  /** A card is a message only. The chat outbox protects it on reload. */
  card?: boolean;
  failed?: { kind: "failed"; error: string } | { kind: "refused"; why: string };
};

export const unsent = data<readonly Unsent[]>({ label: "board.unsent", initial: [] });

export const answerDrafts = data<Readonly<Record<string, string>>>({
  label: "board.answerDrafts",
  initial: {},
});

/** The tab restores an interrupted answer for inspection, never automatic replay. A note may already have landed. */
const protectAnswers = resource({
  label: "board.protectAnswers",
  depends: { open: unsent.controller, drafts: answerDrafts.controller },
  factory: ({ open, drafts }, { defer }) => {
    if (typeof window === "undefined") return;
    const key = "mission.pending-answers";
    const restore = (one: Delivery): Unsent => {
      const why = "Page reloaded. Check before trying again.";
      return {
        ...one,
        retry: true,
        failed: one.noted ? { kind: "failed", error: why } : { kind: "refused", why },
      };
    };
    try {
      const rows = z.array(delivery).parse(JSON.parse(sessionStorage.getItem(key) ?? "[]"));
      if (rows.length) {
        open.set(rows.map(restore));
        drafts.update((all) => ({
          ...all,
          ...Object.fromEntries(
            rows.filter((row) => row.draft !== undefined).map((row) => [row.key, row.draft ?? ""]),
          ),
        }));
      }
      sessionStorage.removeItem(key);
    } catch {
      /* An unavailable store must not block answering. */
    }

    const save = (event: PageTransitionEvent) => {
      if (event.persisted || !open.get().length) return;
      const rows = open
        .get()
        .filter((one) => !one.card)
        .map(({ failed: _why, ...one }) => ({ ...one, draft: drafts.get()[one.key] ?? one.draft }));
      try {
        sessionStorage.setItem(key, JSON.stringify(rows));
      } catch {
        /* The browser also warns before leaving. */
      }
    };
    const warn = (event: BeforeUnloadEvent) => {
      if (open.get().length) event.preventDefault();
    };
    window.addEventListener("pagehide", save, true);
    window.addEventListener("beforeunload", warn);
    defer(() => {
      window.removeEventListener("pagehide", save, true);
      window.removeEventListener("beforeunload", warn);
    });
  },
});

/** A refused note never overrides an answer from elsewhere. A known delivery failure still needs the human. */
const showsAnswer = resource({
  label: "board.showsAnswer",
  factory: () => (ask: AskOf, open: readonly Unsent[]) => {
    const key = `${ask.project}/${ask.slug} ${ask.leg} ${ask.since}`;
    if (open.some((one) => one.key === key && one.card)) return true;
    const held = open.find((one) => one.key === key);
    if (!held || held.failed?.kind === "refused") return !!ask.answered;
    return !held.failed;
  },
});

/** A second ask can replace the first without a state change. Use the last ask line, as answeredOf does. */
export const questionOf = resource({
  label: "board.questionOf",
  factory: () => (one: Leg) =>
    one.state === "ask" && one.textAt ? { ...one, since: one.textAt } : one,
});

export const answerSays = resource({
  label: "board.answerSays",
  depends: { protectAnswers, shown: showsAnswer, questionOf },
  factory: ({ shown, questionOf }) => ({
    shown,
    resting: (mission: Mission): Mission["state"] =>
      mission.state === "ask" ? "next" : mission.state,
    stateOf: (mission: Mission, open: readonly Unsent[], permission = false): Mission["state"] => {
      if (mission.retired && !permission) return mission.state === "ask" ? "next" : mission.state;
      const asks = mission.legs.filter((one) => one.state === "ask");
      const waits = mission.legs.some((one) => {
        if (one.state === "ask") return !shown({ ...mission, ...questionOf(one) }, open);
        const key = `${mission.project}/${mission.slug} ${one.leg} `;
        return one.state === "now" && open.some((item) => item.failed && item.key.startsWith(key));
      });
      return permission || waits ? "ask" : asks.length ? "now" : mission.state;
    },
  }),
});
