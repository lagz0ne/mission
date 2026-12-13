import { capsule, data, operation, remoteData, resource, tag } from "@tinkered/core";

// The build a tab runs, and the one the server serves (the human, 12-13: "version onto splash page and a banner on
// version gap so i can update"). A build's stamp is its UTC date and time, as CalVer has it (2026.12.13-1520): the build
// writes it in the page (vite.config.ts, cmds/index.html), the server reads it from the page it serves and keeps it in a
// live cell. A tab whose page names another stamp is on an older build: it offers the update (update-banner.tsx). The
// cell comes again each time the socket does, so a deploy (a restart) reaches every open tab without a poll.

/** The stamp of the build the server serves; empty in dev, where there is no built page. */
export const build = data<string>({ label: "shell.build", initial: "" });

/** The served build, live in each tab that reads it. */
export const buildLive = remoteData({ build });

/** The page the server serves: the built one, or none in dev. */
const page = tag<string>({ label: "shell.build.page" });

/** The stamp the served page names, into the live cell; none (dev, or a page the build did not fill in) is empty. */
export const stampBuild = operation({
  label: "shell.build.stamp",
  depends: { page, build: build.controller },
  run: ({ page, build }) => {
    const found = /<meta name="mission-build" content="([^"%]+)"/.exec(page);
    build.set(found?.[1] ?? "");
    return build.get();
  },
});

/** The stamp of the page this tab runs: its meta, as the build filled it in; else empty. */
export const ownBuild = resource({
  label: "shell.build.own",
  depends: {},
  factory: () => {
    const content =
      globalThis.document?.querySelector('meta[name="mission-build"]')?.getAttribute("content") ?? "";
    return content.includes("%") ? "" : content;
  },
});

/** The build, live: the server serves it (`builds.live({ serve: true })`), each tab reads it. */
export const builds = capsule({ label: "build", exports: { live: buildLive } });

/** The server's side: the stamp of the page it serves (`buildServer({ page })`), in the cell from its start. */
export const buildServer = capsule({
  label: "build.server",
  config: { page: page.required },
  exports: { stampBuild },
  hooks: {
    async start({ next, run }) {
      const done = await next();
      await run(stampBuild, {}, { role: "handler", explain: "The build this server serves" });
      return done;
    },
  },
});
