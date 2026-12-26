import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { attach, pictures } from "@/paseo/feed";

// A picture put on a message: a phone photo is drawn smaller in the browser before it goes (the socket and the model
// take less); a small picture, a GIF and bytes the browser cannot read go as they are.

/** A picture of this size as a file of this type: smooth as a photo, or full of noise so it does not pack small. */
const picture = async (width: number, height: number, type: string, noisy = false) => {
  const canvas = new OffscreenCanvas(width, height);
  const pen = canvas.getContext("2d");
  const noise = pen?.createImageData(width, height);
  if (!pen || !noise) throw new Error("no canvas");

  if (!noisy) {
    const sky = pen.createLinearGradient(0, 0, width, height);
    sky.addColorStop(0, "#36c");
    sky.addColorStop(1, "#fc6");

    pen.fillStyle = sky;
    pen.fillRect(0, 0, width, height);
    return new File([await canvas.convertToBlob({ type })], "photo", { type });
  }

  for (let at = 0; at < noise.data.length; at += 65536) {
    crypto.getRandomValues(noise.data.subarray(at, at + 65536));
  }
  for (let at = 3; at < noise.data.length; at += 4) noise.data[at] = 255;

  pen.putImageData(noise, 0, 0);
  const blob = await canvas.convertToBlob({ type });
  return new File([blob], "photo", { type });
};

/** A phone screenshot: flat colours and text, as a PNG. */
const screenshot = async (width: number, height: number) => {
  const canvas = new OffscreenCanvas(width, height);
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("no canvas");

  pen.fillStyle = "#f4f4f5";
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = "#18181b";
  pen.font = "48px sans-serif";
  for (let row = 1; row < 50; row += 1) pen.fillText(`Line ${row} of the chat`, 60, row * 56);
  return new File([await canvas.convertToBlob({ type: "image/png" })], "shot.png", { type: "image/png" });
};

/** A picture's size, as the browser reads its bytes (none: the picture is missing). */
const sizeOf = async (one?: { mimeType: string; data: string }) => {
  if (!one) throw new Error("no picture there");

  const bytes = Uint8Array.from(atob(one.data), (sign) => sign.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: one.mimeType }));
  return { width: bitmap.width, height: bitmap.height, bytes: bytes.length };
};

test("a picture over 2000 px goes at most 2000 px (a screenshot stays a PNG under 1 MB, a photo is a JPEG); one over 1 MB goes as a JPEG; a small picture, a GIF and unreadable bytes go as they are", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] });
  const big = await picture(3000, 2000, "image/png");
  const heavy = await picture(1200, 800, "image/png", true);
  const small = await picture(100, 80, "image/png");
  const shot = await screenshot(1290, 2796);
  const thin = await picture(1, 5000, "image/jpeg");
  const gif = new File([new Uint8Array([71, 73, 70])], "a.gif", { type: "image/gif" });
  const broken = new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" });
  expect(heavy.size).toBeGreaterThan(1024 * 1024);

  await scope.run(attach, { input: { agent: "a1", files: [big, heavy, small, gif, broken, shot, thin] } });
  const [made, packed, kept, still, bytes, screen, line] = (await scope.resolve(pictures)).a1 ?? [];

  // a screenshot stays a PNG, its text sharp; a picture 1 px thin stays at least 1 px
  expect(screen?.mimeType).toBe("image/png");
  expect(screen?.fileName).toBe(shot.name);
  expect(await sizeOf(screen)).toMatchObject({ width: 923, height: 2000 });
  expect(line?.mimeType).toBe("image/jpeg");
  expect(await sizeOf(line)).toMatchObject({ width: 1, height: 2000 });

  expect(made?.mimeType).toBe("image/jpeg");
  const shrunk = await sizeOf(made);
  expect([shrunk.width, shrunk.height]).toEqual([2000, 1333]);
  expect(shrunk.bytes).toBeLessThan(200 * 1024);

  expect(packed?.mimeType).toBe("image/jpeg");
  const lighter = await sizeOf(packed);
  expect([lighter.width, lighter.height]).toEqual([1200, 800]);
  expect(lighter.bytes).toBeLessThan(heavy.size);

  expect(kept?.mimeType).toBe("image/png");
  expect(await sizeOf(kept)).toMatchObject({ width: 100, height: 80, bytes: small.size });
  expect(still).toEqual({ mimeType: "image/gif", data: "R0lG", fileName: gif.name });
  expect(bytes).toEqual({ mimeType: "image/png", data: "AQI=", fileName: broken.name });
  await scope.close();
});
