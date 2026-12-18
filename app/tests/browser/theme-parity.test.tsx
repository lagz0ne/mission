import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";

import { Switch } from "@/components/ui/switch";

import "@/style.css";

function view(mode: "light" | "dark") {
  const html = document.documentElement;
  const before = html.classList.contains("dark");
  html.classList.toggle("dark", mode === "dark");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  onTestFinished(() => {
    root.unmount();
    host.remove();
    html.classList.toggle("dark", before);
  });
  flushSync(() =>
    root.render(
      <section className="bg-card">
        <select aria-label="Font">
          <option>Geist</option>
        </select>
        <Switch aria-label="Off" defaultChecked={false} />
        <Switch aria-label="On" defaultChecked />
        <pre className="bg-muted">
          <code>
            {["keyword", "string", "number", "title", "attr", "comment", "deletion"].map((kind) => (
              <span key={kind} className={"hljs-" + kind}>
                {kind}
              </span>
            ))}
          </code>
        </pre>
      </section>,
    ),
  );

  return host;
}

// Let the browser resolve the actual paints, including OKLCH mixes and translucent tracks.
function luminance(...layers: string[]) {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  for (const color of layers) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  }

  const [r = 0, g = 0, b = 0] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: number, b: number) {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

for (const mode of ["light", "dark"] as const) {
  test("theme parity: native controls inherit the selected " + mode + " scheme", () => {
    const select = view(mode).querySelector("select");
    if (!select) throw Error("No select");
    expect(getComputedStyle(select).colorScheme).toBe(mode);
  });

  test("theme parity: both switch positions stay distinct in " + mode, () => {
    const host = view(mode);
    const toggles = host.querySelectorAll('[data-slot="switch"]');
    expect(toggles.length).toBe(2);

    for (const toggle of toggles) {
      const thumb = toggle.querySelector('[data-slot="switch-thumb"]');
      if (!thumb || !toggle.parentElement) throw Error("Missing switch parts");

      const surface = getComputedStyle(toggle.parentElement).backgroundColor;
      const track = getComputedStyle(toggle).backgroundColor;
      const knob = getComputedStyle(thumb).backgroundColor;
      expect(
        ratio(luminance(surface, track), luminance(surface, track, knob)),
      ).toBeGreaterThanOrEqual(3);
    }
  });

  test("theme parity: syntax against the " + mode + " reply code background", () => {
    const pre = view(mode).querySelector("pre");
    if (!pre) throw Error("No code block");

    const background = luminance(getComputedStyle(pre).backgroundColor);
    for (const token of pre.querySelectorAll("span")) {
      const ink = luminance(getComputedStyle(token).color);
      expect.soft(ratio(background, ink), token.className).toBeGreaterThanOrEqual(4.5);
    }
  });
}
