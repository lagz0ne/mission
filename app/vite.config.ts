import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { gates } from "@tinkered/cli/config";
import { pageGuard } from "@tinkered/cli/vite";
import react from "@vitejs/plugin-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defineConfig, type Plugin } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";

import { clientMeta } from "./scripts/client-meta";
import { Logo } from "./src/brand/logo";
import { LoadingMissions, LoadingPlace, places } from "./src/shell/loading";
import { StaticBars } from "./src/shell/places";
import { owners } from "./src/shell/selected";
import { terminalTouchCommand } from "./tests/browser/terminal-touch-command";
import type { TerminalTouchRequest } from "./tests/browser/terminal-touch-contract";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const alias = [
  { find: "~", replacement: at("tinker") },
  { find: "@", replacement: at("src") },
  // The repo root: the board reads the ledgers through its mission tools (server only).
  { find: "@repo", replacement: at("..") },
  // One Core: the root's tools load the app's Core, not their own (scripts/one-core.ts).
  { find: /^@tinkered\/core$/, replacement: at("node_modules/@tinkered/core/dist/index.mjs") },
  // Paseo plugins import react-native: on the web it is react-native-web, as in Paseo's own web app.
  { find: /^react-native$/, replacement: "react-native-web" },
];

/**
 * On: the page runs on Preact 11 (preact/compat), not React, for smaller start code. Off: React, as before. This one
 * switch is the whole way back. React stays in package.json for its types and for the server.
 */
const onPreact = true;

/** React's names, answered by Preact. The browser tests take the same list, with `act` added (tests/browser/react-on-preact.mjs). */
const preact = onPreact
  ? [
      { find: /^react\/jsx-(dev-)?runtime$/, replacement: "preact/jsx-runtime" },
      { find: /^react-dom\/client$/, replacement: at("src/shell/preact-root.ts") },
      { find: /^react-dom$/, replacement: "preact/compat" },
      { find: /^react$/, replacement: "preact/compat" },
    ]
  : [];

const page = [...alias, ...preact];

/**
 * Paseo's plugin SDK and the plugin runtime get their own zod in the build (the SDK's own 4.4.3, as Paseo's client
 * and protocol have). The page's start code uses zod/mini; one shared zod core would keep every export the plugins
 * need in start code. Dev keeps one zod: its dependency bundler does not see this.
 */
const paseoZod: Plugin = {
  name: "mission:paseo-zod",
  apply: "build",
  enforce: "pre",
  resolveId(source, importer, options) {
    if (!importer || !/^zod(\/|$)/.test(source)) return null;
    if (!/node_modules\/@getpaseo\/plugin\/|src\/paseo\/runtime\.tsx$/.test(importer)) return null;
    return this.resolve(source.replace(/^zod/, "paseo-zod"), importer, {
      ...options,
      skipSelf: true,
    });
  },
};

/**
 * Paseo's API (`createPaseoApi`) without its daemon client: the page gives it the relay (src/paseo/relay.ts), which goes
 * through Mission's server. The client and its protocol schemas are 720 KB gzip; the API alone is 6 KB. Dev keeps the
 * real file: its dependency bundler does not see this, and nothing makes a client.
 */
const noDaemonClient: Plugin = {
  name: "mission:no-daemon-client",
  apply: "build",
  enforce: "pre",
  resolveId(source, importer) {
    if (!importer || !/\/daemon-client\.js$/.test(source)) return null;
    if (!/node_modules\/@getpaseo\/client\/dist\//.test(importer)) return null;
    return at("src/paseo/no-daemon-client.ts");
  },
};

/**
 * The build's stamp: its UTC date and time, as CalVer has it (2026.12.13-1520). The page names it (cmds/index.html:
 * the splash and the meta the server and the tab read, src/shell/build.ts). Before Vite's own %ENV% replacement.
 */
const stamp = new Date()
  .toISOString()
  .slice(0, 16)
  .replaceAll("-", ".")
  .replace("T", "-")
  .replace(":", "");

const missionBuild: Plugin = {
  name: "mission:build",
  transformIndexHtml: {
    order: "pre",
    handler(html, context) {
      // The first HTML uses the same outlines as the router, even before the entry file arrives.
      const templates = Object.entries(places).map(
        ([path, name]) =>
          `<template data-path="${path}">${renderToStaticMarkup(createElement(LoadingPlace, { name }))}</template>`,
      );
      const page = html
        .replaceAll("%MISSION_BUILD%", stamp)
        .replace("<!--missions-->", renderToStaticMarkup(createElement(LoadingMissions)))
        .replace("<!--places-->", templates.join(""))
        .replace(
          "<!--bars-->",
          renderToStaticMarkup(
            createElement(StaticBars, { logo: createElement(Logo, { word: false }) }),
          ),
        )
        .replace('"%OWNERS%"', JSON.stringify(owners.map(([route, to]) => [route.source, to])));
      // Dev serves its own shell. Production selects at server start (cmds/pages.ts).
      return context.server && process.env.APP_ONE_PLACE === "1"
        ? page.replace("<html ", '<html data-one-place="1" ')
        : page;
    },
  },
};

/**
 * Vitest keeps each project's transformed modules in TMPDIR/<21 random chars>/ssr and removes the folder only when the
 * run closes. A run stopped by a signal exits first (Vitest's own SIGTERM handler calls process.exit), so the folder
 * stayed: 4 MB each in a RAM-backed /tmp (h-vitest-ssr, 12-16). This removes each project's folder as the process exits.
 */
// Each project loads this file again, so the set of runs already handled lives on globalThis: one exit listener a run.
const sweptKey = Symbol.for("mission.vitest-tmp");
const held = Reflect.get(globalThis, sweptKey);
const swept = held instanceof WeakSet ? held : new WeakSet<object>();
Reflect.set(globalThis, sweptKey, swept);

/** Removes one folder; a folder that cannot go (busy, no right) must not stop the others or change the exit code. */
const drop = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // left for the next sweep
  }
};

const vitestTmp: Plugin = {
  name: "mission:vitest-tmp",
  configureVitest({ vitest }) {
    if (swept.has(vitest)) return;
    swept.add(vitest);

    process.once("exit", () => {
      for (const project of vitest.projects) drop(project.tmpDir);
    });
  },
};

/** The Bun server in dev (`bun --hot cmds/api.ts`): Vite answers the page, Bun the rest. */
const api = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;

export default defineConfig({
  // The browser half: the page and its modules, with React Fast Refresh. Bun runs the server.
  root: at("cmds"),
  // The page build refuses server code in its graph (`.server.` files, bun:, node:). The browser
  // tests below run the server in the page on purpose, so a test run leaves the guard out.
  plugins: [
    process.env.VITEST ? [] : pageGuard(),
    paseoZod,
    noDaemonClient,
    tailwindcss(),
    react(),
    clientMeta(at(".")),
    missionBuild,
    vitestTmp,
  ],
  // A test project takes this list too, beside its own: the server's tests draw with React's server renderer, so only
  // the page and its browser tests get Preact's names.
  resolve: { alias: process.env.VITEST ? alias : page },
  build: {
    outDir: at("dist/client"),
    emptyOutDir: true,
    // All start code in one chunk (Rolldown's `$initial` tag). Left to itself, Rolldown cuts start code into a common
    // chunk for each set of lazy chunks that shares a piece of it; each cut costs glue and compression.
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: "start", tags: ["$initial"] }] } },
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.DEV_PORT ?? 5173),
    // The dev server keeps its port. A test run's browser server (Vitest serves it with this config) takes the
    // next free one: a shared box runs other projects' browser tests too.
    strictPort: !process.env.VITEST,
    proxy: {
      "/rpc": { target: api, ws: true },
      "/api": api,
    },
  },
  test: {
    root: at("."),
    // The shared runner has three CPUs. Some runners also set a smaller share.
    // Both projects must have the same worker limit.
    maxWorkers: Number(process.env.OFFLOAD_CPUS) || 3,
    projects: [
      {
        // The server half and the scripts, on the Bun runtime (`bun --bun vp test`).
        resolve: { alias },
        test: {
          name: "server",
          root: at("."),
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/browser/**", "**/node_modules/**", "tests/.gen-*/**"],
          // one TMPDIR for the run, removed at its end: tests leave their mkdtemp dirs in it (tests/tmp.setup.ts)
          globalSetup: ["tests/tmp.setup.ts"],
        },
      },
      {
        // The page's modules, in a real Chromium, on what the page ships (Preact when onPreact).
        // The browser project inherits the React plugin from the root config.
        resolve: {
          alias: [
            { find: /^node:crypto$/, replacement: at("tests/browser/no-crypto.ts") },
            ...(onPreact
              ? [{ find: /^react$/, replacement: at("tests/browser/react-on-preact.mjs") }]
              : []),
            ...page,
          ],
        },
        // Found up front, so a first run does not reload the page mid-test.
        optimizeDeps: {
          // Keep the static and dynamic Lucide imports together. Each isolated file otherwise
          // fetches over 2,000 icon modules from the browser test server.
          rolldownOptions: {
            output: { codeSplitting: { groups: [{ name: "icons", test: /lucide-react/ }] } },
          },
          include: [
            "@base-ui/react/collapsible",
            "@getpaseo/protocol/timeline-turn",
            "@tinkered/core/testing",
            "@tinkered/react",
            ...(onPreact
              ? ["preact/compat", "preact/compat/client", "preact/jsx-runtime", "preact/test-utils"]
              : ["react-dom/client"]),
            "@tanstack/react-router",
            "@tanstack/router-core",
            "react-spinners/esm/PacmanLoader",
          ],
        },
        test: {
          name: "browser",
          root: at("."),
          include: ["tests/browser/**/*.test.tsx"],
          setupFiles: ["tests/browser/exits.setup.ts"],
          // the exits' write after a file is a call to the test server: on a loaded box it waits its turn (12-15)
          hookTimeout: 120_000,
          // a test's first lazy chunk is transformed on demand: under a full check on a shared box that alone passed 15 s
          // (slash, stream-shift, 12-15; 1 s and 13 s alone)
          testTimeout: 45_000,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
            commands: {
              terminalTouch: (context: any, request: TerminalTouchRequest) =>
                terminalTouchCommand(context, request, at(".")),
            },
          },
        },
      },
    ],
  },
  // Markdown fences keep the line breaks we wrote.
  fmt: {
    embeddedLanguageFormatting: "off",
    sortImports: {
      customGroups: [{ groupName: "base", elementNamePattern: ["~/**"] }],
      groups: [
        "builtin",
        "external",
        "base",
        "internal",
        ["parent", "sibling", "index"],
        "style",
        "unknown",
      ],
    },
  },
  lint: {
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import"],
    jsPlugins: [
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
      { name: "tinker", specifier: "@tinkered/cli/lint" },
    ],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      complexity: ["error", { max: 8 }],
      // A capsule root answers each call with a promise (Core ADR 0128): await it.
      "typescript/no-floating-promises": "error",
      "tinker/blank-lines": "error",
      "tinker/body-steps": "error",
      // Another capsule's cell is read through its export, or changed by its op (ADR 0123).
      "tinker/cell-write": "warn",
      curly: ["error", "multi-line"],
      "import/no-relative-parent-imports": "error",
      // Misreads Vite's `?raw` text imports as missing default exports.
      "import/default": "off",
    },
    // Type errors come from `bun run typecheck` (tsc), so the linter does not type check.
    options: { typeAware: true, typeCheck: false },
    overrides: [
      // Plain Node scripts have no tsconfig, so `@/` cannot reach them.
      {
        files: ["**/*.mjs", "**/*.js", "**/*.cjs"],
        rules: { "import/no-relative-parent-imports": "off" },
      },
      // The kind gate and the cast gate (`tinker check`, types stage): the app's own code.
      { files: ["src/**"], rules: gates },
    ],
  },
});
