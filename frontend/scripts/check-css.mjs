/**
 * Style guard (docs/DESIGN.md).
 *
 * The shell keeps two promises that are easy to break by hand:
 *  - chrome type never leaves the declared micro scale (--text-2xs … --text-sm),
 *    so no raw 11–14px font-size creeps back into a component rule;
 *  - surfaces never fill with a translucent white paper slab, which reads as a
 *    glowing card on the dark surface and has to be patched per class.
 *
 * Run: node scripts/check-css.mjs  (wired into `npm run build`).
 */
import fs from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..", "src");
const offScaleSizes = new Set([
  "0.68rem",
  "0.7rem",
  "0.72rem",
  "0.74rem",
  "0.75rem",
  "0.76rem",
  "0.78rem",
  "0.8rem",
  "0.8125rem",
  "0.82rem",
  "0.83rem",
  "0.84rem",
  "0.85rem",
  "0.875rem",
  "11px",
  "12px",
]);
const paperFill = /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0\.[3-9]\d*\s*\)/;
const failures = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!entry.name.endsWith(".css")) {
      continue;
    }
    const lines = fs.readFileSync(full, "utf8").split("\n");
    lines.forEach((line, index) => {
      const size = /font-size:\s*([^;{}]+);/.exec(line);
      if (size !== null && offScaleSizes.has(size[1].trim())) {
        failures.push(`${path.relative(root, full)}:${index + 1} off-scale font-size ${size[1].trim()}`);
      }
      if (paperFill.test(line)) {
        failures.push(`${path.relative(root, full)}:${index + 1} light-only paper fill (use var(--card) mix)`);
      }
    });
  }
}

walk(root);

if (failures.length > 0) {
  console.error("Style guard failed (docs/DESIGN.md):");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log("Style guard passed");
