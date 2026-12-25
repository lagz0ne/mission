import { noMail, noReviewerMail } from "./review.ts";
import { projectOwner, verifyReporter } from "./project-chat.ts";

type Refuse = (message: string) => never;
type RecordOfAgent = { id?: string; labels?: Record<string, string>; metadata?: Record<string, unknown> };

// Resolve before taking the destination lock. No lead of the intended peer is needed.
export async function leadSource(records: readonly RecordOfAgent[], remote: string | undefined, id: string,
  discover: () => Promise<Parameters<typeof projectOwner>[0]>, fail: Refuse): Promise<string> {
  if (remote) {
    if (remote.endsWith("/reporter")) fail("a reporter on another host sends no message");
    return remote;
  }
  // A missing local file must not turn a live lead into an unmarked sender.
  if (id && !records.length) records = (await discover()).filter(a => a.id === id);
  if (records.some(r => r.labels?.role === "doer" || (r.metadata?.mission as { role?: string } | undefined)?.role === "doer")) fail(noMail);
  if (records.some(r => (r.metadata?.mission as { role?: string } | undefined)?.role === "reviewer")) fail(noReviewerMail);
  const lead = records.find(r => r.labels?.role === "lead");
  const labels = lead?.labels;
  if (!lead) return "";
  if (!labels?.project || !labels.mission) return fail("incomplete sending lead. Run: mission doctor");
  if (records.length !== 1) fail("ambiguous sending lead. Run: mission doctor");
  const key = labels.project + "/" + labels.mission;
  const tag = lead?.metadata?.mission as { key?: string } | undefined;
  if (tag?.key && tag.key !== key) fail("sending lead has conflicting mission records. Run: mission doctor");
  return key;
}

export function coordination(from: string, target: { p: string; s: string }, text: string,
  flags: { own: boolean; fyi: boolean; now: boolean; remote: boolean }): string | undefined {
  const key = target.p + "/" + target.s;
  if (!from.startsWith(target.p + "/") || from === key || from.endsWith("/reporter")) return;
  const intent = [flags.own && "--ask", flags.now && "--now", flags.fyi && "--fyi"].filter(Boolean).join(" ") || "plain";
  return `Coordination from the lead of ${from}${flags.remote ? " on another host" : ""} for ${key} (${intent}, no human mandate).\n${text}`;
}

// The wake Project chat gets when lead activity changed (server/manager-updates.ts). The app shows it as the coordinator's
// (app/src/paseo/peer.ts), so a change here must keep that shape.
export function managerUpdate(p: string): string {
  return `Project coordination only. Lead activity changed. Refresh mission board ${p} and mission news ${p} --mark. Verify current evidence before acting. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.`;
}

export async function verifiedManager(p: string, discover: () => Promise<Parameters<typeof projectOwner>[0]>,
  records: (id: string) => readonly RecordOfAgent[], fail: Refuse): Promise<string> {
  const key = p + "/reporter";
  const refuse = (why: string): never => fail(`cannot route coordination to ${key} (${why}). Nothing sent. Check mission doctor or open Project chat with mission reporter ${p}`);
  const roster = await discover().catch(() => refuse("cannot read Paseo"));
  const id = projectOwner(roster, { p, s: "reporter" }, refuse);
  if (!id) return refuse("missing manager");
  const local = records(id), labels = local[0]?.labels;
  if (labels?.role !== "lead" || labels.project !== p || labels.mission !== "reporter") return refuse("unverified manager");
  verifyReporter(local, roster, id, p, refuse);
  return id;
}
