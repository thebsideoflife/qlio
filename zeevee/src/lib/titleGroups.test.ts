import assert from "node:assert/strict";
import { groupTitles, titleRoot } from "./titleGroups";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};
const t = (id: string, parentTitleId: string | null = null) => ({ id, parentTitleId });

check("joined titles nest under their top title", () => {
  const groups = groupTitles([t("sopranos"), t("pine", "sopranos"), t("nashville"), t("college", "sopranos")]);
  assert.deepEqual(groups.map((g) => [g.root.id, g.members.map((m) => m.id)]), [
    ["sopranos", ["sopranos", "pine", "college"]],
    ["nashville", ["nashville"]],
  ]);
});
check("a child listed before its parent still lands in the parent's group", () => {
  assert.deepEqual(groupTitles([t("pine", "sopranos"), t("sopranos")]).map((g) => g.members.map((m) => m.id)), [["sopranos", "pine"]]);
});
check("chains resolve to the top; deleted parents and loops don't trap a title", () => {
  const byId = new Map([t("a"), t("b", "a"), t("c", "b"), t("x", "gone"), t("p", "q"), t("q", "p")].map((a) => [a.id, a]));
  assert.equal(titleRoot(byId.get("c")!, byId), "a");
  assert.equal(titleRoot(byId.get("x")!, byId), "x");
  assert.ok(["p", "q"].includes(titleRoot(byId.get("p")!, byId)));
});
console.log(`title-groups: ${checks} checks passed`);
