import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { ScopeProvider, useData } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { build, buildServer, builds, ownBuild, stampBuild } from "@/shell/build";
import { UpdateBanner } from "@/shell/update-banner";

import "@/style.css";

// The version (the human, 12-13: "version onto splash page and a banner on version gap so i can update"): the page
// names its build, the server serves the build it has, and a tab on another one offers the update.

/** What the tab reads of the served build, for the test to wait on. */
function Seen() {
  const served = useData(builds.live.build);
  return <i data-seen={served} />;
}

/** A page as the build writes it: its meta names the stamp. */
const pageOf = (stamp: string) => `<head><meta name="mission-build" content="${stamp}" /></head>`;

test("the server reads its page's stamp; one the build did not fill in (dev) is none", async () => {
  const built = await createScope({
    capsules: [exits({ store: localStorage }), buildServer({ page: pageOf("2026.12.13-1520") })],
  }).ready;
  expect(built.controller(build).get()).toBe("2026.12.13-1520");
  expect(await built.run(stampBuild, {})).toBe("2026.12.13-1520");
  await built.close();

  const dev = await createScope({
    capsules: [exits({ store: localStorage }), buildServer({ page: pageOf("%MISSION_BUILD%") })],
  }).ready;
  expect(await dev.run(stampBuild, {})).toBe("");
  await dev.close();
});

test("a newer build on the server: a line over the screen offers the update; the same build says nothing", async () => {
  const meta = document.createElement("meta");
  meta.name = "mission-build";
  meta.content = "2026.12.13-1500";
  document.head.append(meta);

  const server = await createScope({
    capsules: [
      builds.live({ serve: true }),
      buildServer({ page: pageOf("2026.12.13-1500") }),
      memory.server({ services: [builds.live] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      builds.live({ read: memory.client }),
    ],
  }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <Seen />
        <UpdateBanner />
      </ScopeProvider>,
    ),
  );

  // the tab's own build is its page's; the same build on the server: the tab reads it, and says nothing
  expect(await tab.resolve(ownBuild)).toBe("2026.12.13-1500");
  await expect.poll(() => host.querySelector("[data-seen]")?.getAttribute("data-seen")).toBe("2026.12.13-1500");
  expect(host.querySelector("[data-update]")).toBeNull();

  // a deploy: the server serves a newer one; the line says so, with its stamp and Update
  await act(async () => server.controller(build).set("2026.12.13-1600"));
  await expect
    .poll(() => host.querySelector("[data-update]")?.textContent)
    .toBe("A new version is ready 2026.12.13-1600Update");
  const line = host.querySelector("[data-update]");
  expect(line?.getAttribute("role")).toBe("status");
  expect([...(line?.querySelectorAll("button") ?? [])].map((one) => one.textContent)).toEqual([
    "Update",
  ]);

  await act(async () => root.unmount());
  host.remove();
  meta.remove();
  await tab.close();
  await server.close();
});
