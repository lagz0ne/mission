// Row 8. The built app talks only to the scratch home daemon. Never give the
// browser a daemon credential or replace the plugin RPCs with test answers.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "../app/node_modules/playwright";

const app = join(import.meta.dir, "../app");

// Use only the packaged code, without a user's plugin settings or data.
export function stageGenui(base: string): string {
  if (!existsSync(join(app, "dist/server"))) throw new Error("Build Mission's app first: cd app && bun run build");
  const plugins = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugins/genui");
  const packages = process.env.OPS_GENUI_DIR ? [process.env.OPS_GENUI_DIR] :
    (existsSync(plugins) ? readdirSync(plugins) : []).map(id => join(plugins, id, "node_modules/paseo-plugin-genui"));
  const source = packages.find(dir => {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) return false;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    return pkg.name === "paseo-plugin-genui" && pkg.version === "0.3.3";
  });
  if (!source) throw new Error("Set OPS_GENUI_DIR to the unpacked paseo-plugin-genui 0.3.3 package");
  const dir = join(base, "genui");
  cpSync(source, dir, { recursive: true });
  return dir;
}

type Proof = {
  env: Record<string, string>; side: "home" | "linked"; marker: string;
  output: string; image: string; server: string; log(message: string): void;
};

export async function checkViews({ env, side, marker, output, image, server, log }: Proof): Promise<void> {
  mkdirSync(output, { recursive: true });
  const path = (suffix: string) => join(output, side + suffix + ".png");
  const proc = Bun.spawn([join(app, "dist/server")], {
    cwd: app, stdout: "pipe", stderr: "ignore",
    env: { ...env, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production", APP_GATE: "off",
      VICTORIA_TRACES_URL: "http://127.0.0.1:9/traces", VICTORIA_LOGS_URL: "http://127.0.0.1:9/logs" },
  });
  const ready = new Promise<string>((resolve, reject) => {
    let said = "";
    proc.stdout.pipeTo(new WritableStream({ write(chunk) {
      said = (said + new TextDecoder().decode(chunk)).slice(-2048);
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(said);
      if (match) resolve(match[1]);
    } })).catch(reject);
  });
  const timeout = setTimeout(() => proc.kill(), 25000);
  try {
    const url = await Promise.race([ready, proc.exited.then(() => {
      throw new Error("scratch app did not listen on loopback. Rebuild matching client and server with cd app && bun run build");
    })]);
    clearTimeout(timeout);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1540, height: 1080 } });
      page.setDefaultTimeout(18000);
      page.on("pageerror", e => log("browser: " + e.message.slice(0, 250)));
      const chat = page.locator("[data-chat-pane]");
      const panel = page.locator("[data-file-panel]");
      const line = 'export const origin = "' + marker + '";';
      try {
        await page.goto(url + "/m/ops/probe", { waitUntil: "domcontentloaded" });
        await chat.getByText("Checkout review").first().waitFor();
        // With a lead the brief can start folded. Wait for the chat first so a
        // brief shown before the lead arrives cannot satisfy the check.
        const brief = page.getByRole("button", { name: "Open the brief" });
        if (await brief.isVisible()) await brief.click();
        await page.locator('[aria-label="Road"]').getByText("measure what fails", { exact: false }).first().waitFor();
        await chat.getByText(marker, { exact: false }).first().waitFor();
        const expected = "data:image/png;base64," + readFileSync(image).toString("base64");
        const badge = chat.locator('img[src^="data:image/png;"]').first();
        await badge.waitFor();
        if (await badge.getAttribute("src") !== expected) throw new Error("image bytes do not match the checkout");
        await badge.evaluate((img: { decode(): Promise<void> }) => img.decode());
        await chat.getByText("README", { exact: true }).first().click();
        await chat.getByText("Change from " + marker, { exact: false }).first().waitFor();
        await page.screenshot({ path: path("") });
        // File and Snippet share their label. Only the snippet header is outside a link.
        const snippet = chat.getByText("example.ts:2", { exact: true }).and(chat.locator(":not(a, a *)"));
        for (const [name, link] of [
          ["markdown", chat.getByRole("link", { name: "Open source" })],
          ["snippet", snippet],
          ["file", chat.locator('a [role="button"]').filter({ hasText: "example.ts" }).first()],
        ] as const) {
          await link.click();
          await panel.locator('[data-line="2"][data-marked]').filter({ hasText: line }).waitFor();
          const full = panel.getByRole("link", { name: "Open full" });
          const href = await full.getAttribute("href");
          if (!href || (new URL(href, url).searchParams.get("host") || "") !== server) throw new Error(name + " linked the wrong host");
          if (name === "file") {
            await page.screenshot({ path: path("-panel") });
            await full.click();
            await page.locator('[data-file="example.ts"] [data-line="2"][data-marked]').filter({ hasText: line }).waitFor();
            await page.screenshot({ path: path("-full") });
          } else {
            await page.keyboard.press("Escape");
            await panel.waitFor({ state: "hidden" });
          }
          log(side + ": " + name + " opened the checkout at line 2");
        }
      } catch (error) {
        log(side + " body: " + (await page.locator("body").innerText().catch(() => "")).slice(0, 900));
        await page.screenshot({ path: path("-failure") }).catch(() => {});
        throw error;
      }
    } finally { await browser.close(); }
  } finally {
    clearTimeout(timeout);
    proc.kill();
    await proc.exited;
  }
}
