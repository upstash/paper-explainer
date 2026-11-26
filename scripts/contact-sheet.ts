/**
 * QA helper: tile evenly spaced frames of a video into one image (ffmpeg runs in a box).
 *   npx tsx --env-file=.env scripts/contact-sheet.ts <video url> <out.jpg> [cols=4] [rows=4]
 */
import { Box } from "@upstash/box";
import fs from "node:fs";
const [url, out, cols = "4", rows = "4"] = process.argv.slice(2);
const n = Number(cols) * Number(rows);
const box = await Box.fromSnapshot(process.env.BASE_SNAPSHOT_ID!, { size: "medium", name: `paper-explainer-qa-${Date.now() % 100000}` });
try {
  const r = await box.exec.command(
    `cd /tmp && curl -sSf -o v.mp4 '${url}' && D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 v.mp4) && ` +
      `ffmpeg -v error -y -i v.mp4 -vf "fps=${n}/$D,scale=640:-2,tile=${cols}x${rows}" -frames:v 1 -q:v 4 sheet.jpg && ` +
      `ffmpeg -i v.mp4 -af volumedetect -vn -f null - 2>&1 | grep -E 'mean_volume|max_volume' ; echo duration $D`,
  );
  console.log(r.result);
  fs.writeFileSync(out, Buffer.from(await box.files.read("/tmp/sheet.jpg", { encoding: "base64" }), "base64"));
} finally {
  await box.delete();
}
