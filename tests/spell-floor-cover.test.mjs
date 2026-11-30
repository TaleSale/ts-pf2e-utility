import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { segmentPolygonIntervals } from "../scripts/utility/obstructing-forest-geometry.js";
const source = fs.readFileSync(new URL("../scripts/utility/obstructing-forest.js", import.meta.url), "utf8");
const context = vm.createContext({ segmentPolygonIntervals, MODULE_ID: "ts-pf2e-utility" });
vm.runInContext(source.slice(source.indexOf("function spellCoverBetween("), source.indexOf("async function calculateSpellCover(")), context);
function wall(cover = "standard") {
  const tree = [{ points: [40, -20, 60, -20, 60, 20, 40, 20] }];
  tree.testPoint = ({ x, y }) => x > 40 && x < 60 && y > -20 && y < 20;
  return { flags: { "ts-pf2e-utility": { spellFloor: { cover } } }, levels: ["ground"], elevation: { bottom: 0, top: 10 }, polygonTree: tree };
}
const cover = (regions, y = 0, level = "ground", z = 0) => context.spellCoverBetween({ regions }, { x: 0, y }, { x: 100, y }, level, z, z)?.level ?? null;
test("spell cover uses strongest intersected region and ignores placement templates", () => {
  assert.equal(cover([wall("lesser"), wall("greater")]), "greater");
  assert.equal(cover([wall("full")]), "full");
  const r = wall(); r.flags["ts-pf2e-utility"].spellFloor.placement = true;
  assert.equal(cover([r]), null);
});
test("spell cover respects contour, holes, height and scene level", () => {
  assert.equal(cover([wall()], 30), null);
  assert.equal(cover([wall()], 0, "upstairs"), null);
  assert.equal(cover([wall()], 0, "ground", 10), null);
  assert.equal(cover([wall()], 0, "ground", 5), "standard");
  const r = wall();
  r.polygonTree.push({ points: [45, -5, 55, -5, 55, 5, 45, 5], isHole: true });
  r.polygonTree.testPoint = ({ x, y }) => x > 40 && x < 60 && Math.abs(y) < 20 && !(x > 45 && x < 55 && Math.abs(y) < 5);
  assert.equal(context.spellCoverBetween({ regions: [r] }, { x: 46, y: 0 }, { x: 54, y: 0 }, "ground", 0, 0), null);
  assert.equal(cover([r]), "standard");
});
