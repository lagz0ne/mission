// Which account a lead runs on (mission/account-auto-rotation; the human, 12-16: "auto rotation expired account is
// needed ... via expiry and reset (that would support for both subs and tokens"). An account is a Paseo provider: claude,
// or a profile built on it with its own sign-in. "rotation" in the config names them. A new lead goes to the account with
// the most room; an account is out while a window is at switchAt % or more (until that window resets), or while the daemon
// says it cannot be used (a token that expired: until a human signs it in again). A window whose reset time has passed
// counts as empty: the usage the daemon kept is from before the reset.
import { type Operation, operation } from "@tinkered/core";

import { cfg } from "./deps.ts";
import type { PortAgent, PortUsage } from "./types.ts";

/** How one account stands: its room (100 - its fullest live window; null when the daemon said nothing), and when it is
 *  back if it is out ("" for an account that waits on a human). */
export interface AccountRoom { id: string; out: boolean; room: number | null; back: string; why: string }

/** How each account of the rotation stands now, in the config's order. */
export const accountRooms = operation({
  label: "account.rooms",
  depends: { cfg },
  run: (d, { input }: Operation.Ctx<{ usage: PortUsage[] | null; now: number }>): AccountRoom[] => {
    const rot = d.cfg.rotation;
    if (!rot) return [];

    return rot.accounts.map((id) => {
      const said = input.usage?.find((u) => u.id === id);
      if (!said) return { id, out: false, room: null, back: "", why: "" };

      if (said.status !== "available") return { id, out: true, room: 0, back: "", why: said.error || said.status };

      // a reset time that is not said, or not a date, keeps its window live: only a reset that has passed empties it
      const live = said.windows.filter((w) => !Number.isFinite(Date.parse(w.resetsAt)) || Date.parse(w.resetsAt) > input.now);
      // a window whose reset has passed is known empty; a live one with no used % is not known
      const known = said.windows.flatMap((w) => (!live.includes(w) ? [0] : w.usedPct === null ? [] : [w.usedPct]));
      const full = live.filter((w) => (w.usedPct ?? 0) >= rot.switchAt);
      const back = full.map((w) => w.resetsAt).filter((t) => Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? "";
      return { id, out: full.length > 0, room: known.length === 0 ? null : 100 - Math.max(...known), back, why: full.length > 0 ? `${full.map((w) => w.id).join(", ")} full` : "" };
    });
  },
});

/**
 * The provider a new lead runs on: `lead` with its provider swapped for the account with the most room (its model
 * stays). Accounts the daemon says nothing of come after those with room; out ones last, the first back first. No
 * rotation: `lead` as it is. why: what the human should know ("" when nothing).
 */
export const pickAccount = operation({
  label: "account.pick",
  depends: { accountRooms },
  run: (d, { input }: Operation.Ctx<{ lead: string; usage: PortUsage[] | null; now: number }>): { provider: string; why: string } => {
    const rooms = d.accountRooms.run({ input: { usage: input.usage, now: input.now } });
    if (rooms.length === 0) return { provider: input.lead, why: "" };

    // rank: with room (most first), then not known, then out (the first back first; one that waits on a human last)
    const best = rooms
      .map((r, i) => ({ r, i, rank: r.out ? 2 : r.room === null ? 1 : 0 }))
      .sort((p, q) => {
        if (p.rank !== q.rank) return p.rank - q.rank;
        // out: the first back first (one with no time, which waits on a human, last); else the most room first
        if (p.rank === 2) return (Date.parse(p.r.back) || Infinity) - (Date.parse(q.r.back) || Infinity) || p.i - q.i;
        return (q.r.room ?? 0) - (p.r.room ?? 0) || p.i - q.i;
      })[0];
    if (!best) return { provider: input.lead, why: "" };

    const slash = input.lead.indexOf("/");
    const provider = best.r.id + (slash === -1 ? "" : input.lead.slice(slash));
    if (!best.r.out) return { provider, why: "" };

    return {
      provider,
      why: best.r.back
        ? `every account is out; ${best.r.id} is back first, at ${best.r.back}: the lead waits until then`
        : `every account is out; ${best.r.id} waits on a sign-in (${best.r.why})`,
    };
  },
});

/** A lead to move: from its out account to the one picked, after its turn (queue) or now (its turn failed). */
export interface Move { id: string; from: string; to: string; model: string | null; mode: string | null; thinking: string | null; text: string }

/**
 * The leads to move now: a lead whose account is out, that runs a turn (it moves when the turn ends) or whose last turn
 * failed (it moves now, and the move's prompt starts it again). An idle lead stays: its next turn fails if the account
 * is still out, and the next look moves it then. Every account out: no move, the lead waits. A lead is never moved back
 * when its first account resets: each move costs a cold cache.
 */
export const planMoves = operation({
  label: "account.moves",
  depends: { accountRooms, pickAccount },
  run: (d, { input }: Operation.Ctx<{ leads: PortAgent[]; usage: PortUsage[] | null; now: number }>): Move[] => {
    const rooms = d.accountRooms.run({ input: { usage: input.usage, now: input.now } });
    const out = new Map(rooms.filter((r) => r.out).map((r) => [r.id, r]));
    if (out.size === 0) return [];

    return input.leads.flatMap((lead) => {
      const from = out.get(lead.provider ?? "");
      if (!from || (lead.status !== "running" && lead.status !== "error")) return [];

      const picked = d.pickAccount.run({ input: { lead: lead.provider ?? "", usage: input.usage, now: input.now } });
      if (picked.why !== "" || picked.provider === from.id) return [];

      const until = from.back ? ` until ${from.back}` : "";
      const text = `Mission moved you from account ${from.id} (out: ${from.why}${until}) to ${picked.provider}. `
        + "Your context is a handoff of your last turns: read your road and the ledger, then go on with your work.";
      return [{ id: lead.id, from: from.id, to: picked.provider, model: lead.model ?? null, mode: lead.mode ?? null, thinking: lead.thinking ?? null, text }];
    });
  },
});
