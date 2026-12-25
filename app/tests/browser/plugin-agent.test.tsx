import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";
import { chatPlaces } from "@/paseo/far-homes";
import { hostViews } from "@/paseo/hosts";
import { ChatPanels } from "@/paseo/panels";

import { daemon } from "./genui-mount";
import { fakeLink, joined } from "./paseo-side";

// A plugin reads the agent of its chat with Paseo's `useAgent`, with a selector that makes a new object each time,
// as Generative UI 0.4 does to find the folder a card's file is in.
const bundle = `(function (require) {
  var h = require("react").createElement;
  var useAgent = require("@getpaseo/plugin/client").useAgent;
  return { default: function (ctx) {
    ctx.addAgentPanel({
      id: "where",
      title: "Where",
      icon: "Folder",
      Component: function (props) {
        var one = useAgent(props.params.agentId, function (agent) {
          return { cwd: agent.cwd, space: agent.workspaceId, host: agent.hostId, status: agent.status };
        });
        return h("output", null, one ? [one.host, one.space, one.cwd, one.status].join(" ") : "no agent");
      },
    });
    return function () {};
  } };
})`;

const agent = (id: string, cwd: string, status = "idle"): Agent => ({
  id,
  title: id,
  status,
  provider: "claude",
  project: "site",
  workspaceId: "w1",
  cwd,
  model: null,
  createdAt: "",
  updatedAt: "",
  attention: false,
  labels: {},
  asks: [],
});

test("a plugin's useAgent gives the chat's agent, here and on a linked server, and follows its changes", async () => {
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const started = await live.run(backend.launch, {
    input: [{ id: "where-demo", clientBundle: bundle, clientBundleHash: "h1" }],
  });
  expect(started).toEqual({ kind: "launched", running: 1, failed: 0 });

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const show = (id: string) =>
    act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <ChatPanels key={id} agent={id} workspace="w1" />
        </ScopeProvider>,
      ),
    );
  const said = () => document.querySelector("output")?.textContent;
  const press = () => act(async () => element.querySelector("button")?.click());

  try {
    await show("a1");
    await press();
    await expect.poll(said).toBe("no agent");

    await act(async () => live.controller(agents).set([agent("a1", "/srv/here")]));
    await expect.poll(said).toBe("local w1 /srv/here idle");
    await act(async () => live.controller(agents).set([agent("a1", "/srv/here", "running")]));
    await expect.poll(said).toBe("local w1 /srv/here running");

    // an agent on a linked server: that server's, not one with the same id here
    live.resolve(chatPlaces).of([{ agent: "a2", server: "far" }])(element);
    live.controller(agents).set([agent("a2", "/srv/wrong")]);
    const theirs = [agent("a2", "/srv/there")];
    live.controller(hostViews).set({
      far: { state: "done", read: true, out: false, workspaces: [], agents: theirs, error: "" },
    });
    await show("a2");
    await press();
    await expect.poll(said).toBe("far w1 /srv/there idle");
  } finally {
    await act(async () => root.unmount());
    element.remove();
    await live.close();
  }
});
