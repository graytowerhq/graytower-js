// Measures the SDK's cold-start cost on Node: loading the built package and creating a client,
// each in a fresh process, as a serverless function does on a cold start. Prints the median of
// several runs for ESM (import) and CommonJS (require). Run `pnpm build` first.
//
//   node scripts/measure-cold-start.mjs [runs]
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runs = Number(process.argv[2] ?? 25);

// Each child times its own load and constructor with performance.now(), so process start-up
// isn't counted. A key is set so the constructor takes its normal path, not the no-key warning.
const probes = {
  "ESM (import)": `
    const t0 = performance.now();
    const { Graytower } = await import(${JSON.stringify(pathToFileURL(join(root, "dist/index.js")).href)});
    const t1 = performance.now();
    new Graytower({ apiKey: "gts_cold_start_probe" });
    const t2 = performance.now();
    console.log(JSON.stringify([t1 - t0, t2 - t1]));`,
  "CommonJS (require)": `
    const t0 = performance.now();
    const { Graytower } = require(${JSON.stringify(join(root, "dist/index.cjs"))});
    const t1 = performance.now();
    new Graytower({ apiKey: "gts_cold_start_probe" });
    const t2 = performance.now();
    console.log(JSON.stringify([t1 - t0, t2 - t1]));`,
};

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

console.log(`Node ${process.version}, ${process.platform}/${process.arch}, median of ${runs} runs`);
for (const [name, code] of Object.entries(probes)) {
  const load = [];
  const construct = [];
  const type = name.startsWith("ESM") ? "module" : "commonjs";
  for (let i = 0; i < runs; i++) {
    const output = execFileSync(process.execPath, [`--input-type=${type}`, "-e", code], {
      cwd: root,
      env: { ...process.env, GRAYTOWER_SERVER_EVENT_KEY: "" },
    });
    const [l, c] = JSON.parse(output.toString());
    load.push(l);
    construct.push(c);
  }
  console.log(
    `${name}: load ${median(load).toFixed(1)} ms, new Graytower() ${median(construct).toFixed(2)} ms`,
  );
}
