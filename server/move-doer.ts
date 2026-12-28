// What `mission move` asks of a doer: which hosts may have one of the mission, and the proof that doer recovery reads.
import type { Config, Host } from "mission-core/types.ts";
import { crewBook } from "../shared/crew.ts";
import { launchStore } from "./core/launch-store.ts";
import { standing } from "./doer-heal.ts";
import { doerCredentials } from "./remote-doer.ts";

export function moveDoer(c: Config): Required<Pick<Host, "doerHosts" | "doerStands">> {
  return {
    doerHosts: (mission) => {
      const [p = "", s = ""] = mission.split("/"), places = crewBook(launchStore, c.ledgerDir, { p, s }, (why) => { throw new Error(why); }).look();
      return [...new Set([...doerCredentials(c.ledgerDir).assignments(mission).map((b) => b.serverId), ...(typeof places === "string" ? [] : places.map((x) => x.serverId))])].filter((x) => x !== "" && x !== "home");
    },
    doerStands: (ports, host, agentId) => standing(c, ports.map((x) => ({ name: x.id, id: x.id, port: x.port })), host, agentId),
  };
}
