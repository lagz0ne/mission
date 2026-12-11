import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { gates } from "@tinkered/cli/config";
import { pageGuard } from "@tinkered/cli/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";

import { clientMeta } from "./scripts/client-meta";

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

/** The Paseo daemon: the page reaches it on Mission's own origin, at /paseo/ws. Paseo's own port by default. */
const daemon = process.env.PASEO_URL ?? "ws://127.0.0.1:6767";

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
  ],
  resolve: { alias },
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
    strictPort: true,
    proxy: {
      "/rpc": { target: api, ws: true },
      "/api": api,
      // The daemon checks Origin against its own list. Only this page's origin gets through (no other site's page
      // reaches the daemon through here), and the header goes, as from a local client.
      "/paseo/ws": {
        target: daemon,
        ws: true,
        rewrite: () => "/ws",
        configure: (proxy) => {
          proxy.on("proxyReqWs", (request, incoming, socket) => {
            if (incoming.headers.origin !== process.env.PUBLIC_ORIGIN) socket.destroy();
            else request.removeHeader("origin");
          });
        },
      },
    },
  },
  test: {
    root: at("."),
    projects: [
      {
        // The server half and the scripts, on the Bun runtime (`bun --bun vp test`).
        resolve: { alias },
        test: {
          name: "server",
          root: at("."),
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/browser/**", "**/node_modules/**", "tests/.gen-*/**"],
        },
      },
      {
        // The page's modules, in a real Chromium.
        plugins: [react()],
        resolve: { alias },
        // Found up front, so a first run does not reload the page mid-test.
        optimizeDeps: {
          include: [
            "@tinkered/core/testing",
            "@tinkered/react",
            "react-dom/client",
            "@tanstack/react-router",
          ],
        },
        test: {
          name: "browser",
          root: at("."),
          include: ["tests/browser/**/*.test.tsx"],
          setupFiles: ["tests/browser/exits.setup.ts"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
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
