// The mission tools as one Tinker capsule: each command is an operation; main runs one command line.
import { capsule, type Operation, operation } from "@tinkered/core";

import { cmdBoard, cmdList, cmdStatus } from "./board.ts";
import { cmdCloudflare } from "./cloudflare.ts";
import { cmdClaim, cmdFree, cmdWho } from "./claims.ts";
import { type Caller, caller, cfg, host, names as namesData, paseo } from "./deps.ts";
import { cmdDoer } from "./doer-cmds.ts";
import { cmdDoctor } from "./doctor.ts";
import { cmdInbox } from "./inbox.ts";
import { Die, PaseoFail } from "./fail.ts";
import { cmdAdopt, cmdLead, cmdMigrate, cmdNew, cmdReporter, cmdRetire, cmdSend, cmdStart, cmdWorktree } from "./lead-cmds.ts";
import { cmdLedger, cmdLeg, cmdLegShow, cmdNote, ladd } from "./ledger-cmds.ts";
import { cmdMove } from "./move-check.ts";
import { cmdRoad } from "./road-print.ts";
import { cmdCard, cmdNews } from "./news-card.ts";
import { cmdPin, cmdUnpin } from "./pins.ts";
import { cmdFill } from "./fill.ts";
import { cmdReady } from "./ready.ts";
import { cmdRules } from "./rules.ts";
import { cmdTerm } from "./term.ts";
import { cmdTerms } from "./terms.ts";
import { AGENT_USAGE, USAGE } from "./texts.ts";
import { cmdProfile } from "./profile.ts";
import { cmdVerdict } from "./verdict.ts";
import { missionCheck, type Names, nameStep, parseNames } from "../../shared/names.ts";

/** keysOnly: a call of the stdio mission tools (MISSION_VIA=mcp), which gives keys as an agent does, with no more
 *  rights; namesFile: names.json as the command line read it once, so its port reads the same names (rename) */
export interface Call extends Caller { bookFile?: string; argv: string[]; keysOnly?: boolean; namesFile?: { text: string | null } | { error: string } }

/** One command line: its output goes to the host as it comes; the answer is the exit code. */
const main = operation({
  label: "mission.main",
  depends: {
    caller: caller.controller, names: namesData.controller, host: host.required, cfg, ladd, cmdLedger, cmdLeg, cmdLegShow, cmdNote, cmdRoad, cmdRules, cmdNews, cmdCard, cmdClaim, cmdFree, cmdWho,
    cmdCloudflare, cmdBoard, cmdStatus, cmdList, cmdDoctor, cmdReady, cmdFill, cmdStart, cmdMove, cmdMigrate, cmdNew, cmdSend, cmdRetire, cmdAdopt, cmdReporter, cmdWorktree, cmdTerm, cmdTerms, cmdInbox, cmdDoer, cmdLead, cmdPin, cmdUnpin, cmdVerdict, cmdProfile,
  },
  run: async (d, { input }: Operation.Ctx<Call>): Promise<number> => {
    d.caller.set({ agentId: input.agentId, taskActor: input.taskActor, cwd: input.cwd, ...(input.remote ? { remote: input.remote } : {}), ...(input.sender ? { sender: input.sender } : {}), ...(input.tty !== undefined ? { tty: input.tty } : {}), ...(input.farDoer ? { farDoer: true } : {}), ...(input.farReviewer ? { farReviewer: true } : {}), ...(input.tool ? { tool: true } : {}), ...(input.boxed ? { boxed: input.boxed } : {}), ...(input.oneMachine ? { oneMachine: true } : {}) });
    try {
      // names.json (rename): a shown name runs as its key; a merged one follows, reads its old ledger or is refused
      const h = d.host.get(), dir = d.cfg.ledgerDir;
      let names: Names = {};
      if (dir.split("/").includes("..") && !h.isDir(dir)) throw new Die("the ledger folder cannot be resolved through ..");
      // Check before dispatch. Send and other commands can act without the level gate.
      if (input.agentId && h.leftBehind(dir, input.agentId)) throw new Die("this agent was left behind by mission retire and cannot act here.");
      const given = input.namesFile;
      if (given && "error" in given) throw new Die(given.error);
      let text: string | null;
      try { text = given ? given.text : h.read(`${dir}/names.json`, true); }
      catch { throw new Die("names.json cannot be read. Mend it by hand."); }
      try { names = parseNames(text); } catch (x) { throw new Die(x instanceof Error ? x.message : String(x)); }
      // an agent gives the key: its labels, grants and tokens are of keys
      const step = nameStep(input.argv, names, (k) => h.exists(`${dir}/${k}.jsonl`), {
        agent: input.agentId !== "" || input.tool === true || input.sender !== undefined || input.remote !== undefined || input.farDoer === true, keysOnly: input.keysOnly === true,
        // a mission is a ledger or a handoff file, as split finds it
        ledgerId: (k) => { const s = h.stat(`${dir}/${k}.jsonl`); return s ? `${s.dev}:${s.ino}` : undefined; },
        isMission: missionCheck({ exists: (p) => h.exists(p), list: (p) => h.list(p) }, dir, d.cfg.projects) });
      if (step.refuse) throw new Die(step.refuse);
      d.names.set(names);
      if (step.line) h.say(step.line);
      const [c = "", ...a] = step.argv;
      let code: number | void = 0;
      switch (c) {
        case "open": case "log": case "close": await d.ladd.run({ input: { kind: c === "log" ? "step" : c, argv: a } }); break;
        case "ledger": await d.cmdLedger.run({ input: a }); break;
        case "leg": if (a[0] === "show") d.cmdLegShow.run({ input: a.slice(1) }); else await d.cmdLeg.run({ input: a }); break;
        case "note": await d.cmdNote.run({ input: a }); break;
        case "verdict": await d.cmdVerdict.run({ input: a }); break;
        case "pin": await d.cmdPin.run({ input: a }); break;
        case "unpin": await d.cmdUnpin.run({ input: a }); break;
        case "road": d.cmdRoad.run({ input: a }); break;
        case "cloudflare": code = d.cmdCloudflare.run({ input: a }); break;
        case "rules": d.cmdRules.run({ input: a }); break;
        case "news": code = await d.cmdNews.run({ input: a }); break;
        case "card": code = await d.cmdCard.run({ input: a }); break;
        case "claim": code = await d.cmdClaim.run({ input: a }); break;
        case "free": code = await d.cmdFree.run({ input: a }); break;
        case "who": code = await d.cmdWho.run({ input: a }); break;
        case "board": code = await d.cmdBoard.run({ input: a }); break;
        case "status": code = await d.cmdStatus.run({ input: a }); break;
        case "list": code = await d.cmdList.run({ input: a }); break;
        case "doctor": code = await d.cmdDoctor.run({ input: a }); break;
        case "ready": code = await d.cmdReady.run({ input: a }); break;
        case "fill": code = await d.cmdFill.run({ input: a }); break;
        case "start": code = await d.cmdStart.run({ input: a }); break;
        case "move": code = await d.cmdMove.run({ input: { argv: a, bookFile: input.bookFile } }); break;
        case "migrate": code = await d.cmdMigrate.run({ input: a }); break;
        case "worktree": code = await d.cmdWorktree.run({ input: a }); break;
        case "new": code = await d.cmdNew.run({ input: a }); break;
        case "send": code = await d.cmdSend.run({ input: a }); break;
        case "inbox": d.cmdInbox.run({ input: a }); break;
        case "retire": code = await d.cmdRetire.run({ input: a }); break;
        case "doer": await d.cmdDoer.run({ input: a }); break;
        case "profile":
          // the operator's: an agent, and a caller with no terminal, gets the usage that does not name it
          if (input.agentId || input.remote || input.sender || input.farDoer || input.farReviewer || input.tool || input.keysOnly || input.boxed || input.tty === false) throw new Die(AGENT_USAGE);
          await d.cmdProfile.run({ input: a });
          break;
        case "lead": await d.cmdLead.run({ input: a }); break;
        case "adopt": code = await d.cmdAdopt.run({ input: a }); break;
        case "reporter": code = await d.cmdReporter.run({ input: a }); break;
        case "term": code = await d.cmdTerm.run({ input: a }); break;
        case "terms": code = await d.cmdTerms.run({ input: a }); break;
        default: throw new Die(input.agentId || input.remote || input.sender || input.farDoer || input.tool || input.keysOnly ? AGENT_USAGE : USAGE);
      }
      return typeof code === "number" ? code : 0;
    } catch (e) {
      if (input.argv[0] === "rules" && input.argv.includes("--roles")) {
        const why = e instanceof Die ? e.message.replace(/[\r\n]+/g, " ") : "could not read all four role prompts";
        d.host.get().err(`mission: ${why}\n`);
        return 1;
      }
      if (input.argv[0] === "move") { d.host.get().err("The mission could not be checked. Give its exact key.\n"); return 2; }
      if (e instanceof Die) { if (!e.silent) d.host.get().err(`mission: ${e.message}\n`); return e.code; }
      // a call to Paseo failed where the bash CLI has no word of its own: it ends there, with the line of the paseo CLI
      if (e instanceof PaseoFail) { d.host.get().err(`Error: ${e.message}\n`); return 1; }
      throw e;
    }
  },
});

export const mission = capsule({
  label: "mission",
  config: { cfg, host: host.required, paseo: paseo.required },
  exports: { main },
});
