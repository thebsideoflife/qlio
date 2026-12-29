import assert from "node:assert/strict";
import { fixJson, fixText, nameCandidates, nameTokens, validFixes } from "../services/cast/nameFixes";
import { naturalCase } from "../utils/caption-grouping";

const tokens = nameTokens(["Luis Malave", "Froylan Tercero", "Sonia Pizarro", "Lou Pizarro"]);
const words = "Louis grabbed it . Freud said no . Louis ran , Freud followed . Sonia laughed . Then Chicago .".split(" ").map((value, i) => ({ value, start: i, end: i + 0.5 }));
const cands = nameCandidates(words, tokens);
assert.deepEqual(cands.map((c) => c.word).sort(), ["Freud", "Louis"]);
const fixes = validFixes(
  [{ from: "Louis", to: "Luis" }, { from: "Freud", to: "Froy" }, { from: "Chicago", to: "Sonia" }, { from: "Louis", to: "Lewis" }, { from: "Sonia", to: "Sonja" }],
  cands,
  tokens,
);
assert.deepEqual(fixes.map((f) => `${f.from}>${f.to}`), ["Louis>Luis", "Freud>Froy"], "only names on the list, short forms allowed");
const map = new Map(fixes.map((f) => [f.from, f.to]));
assert.equal(fixText("Louis's truck, Louis. Louisville", map), "Luis's truck, Luis. Louisville");
const file = { language: "en", words: [{ value: "Louis,", start: 1.234, end: 1.5 }, { value: "Freud!", start: 2, end: 2.4 }] };
assert.deepEqual(fixJson(file, map), { language: "en", words: [{ value: "Luis,", start: 1.234, end: 1.5 }, { value: "Froy!", start: 2, end: 2.4 }] });
const said = (t: string) => naturalCase(t.split(" ").map((value, i) => ({ value, start: i, end: i + 0.5 }))).map((w) => w.value).join(" ");
assert.equal(said("and i think i'm done, i'll go"), "and I think I'm done, I'll go");
assert.equal(said("i.e. it is fine"), "i.e. it is fine");
console.log("name-fixes: 7 checks passed");
import { soundsAlike } from "../services/cast/nameFixes";
assert.ok(soundsAlike("Louis", "Luis") && soundsAlike("Freud", "Froy") && soundsAlike("Lewie", "Louie"));
assert.ok(!soundsAlike("Tony", "Lou") && !soundsAlike("Chicago", "Sonia") && !soundsAlike("Mark", "Matt"));
console.log("name-fixes: sound-alike checks passed");
