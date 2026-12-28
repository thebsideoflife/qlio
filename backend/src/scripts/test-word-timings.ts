/** Every word gets its own timing, so every word can be edited; normal words keep their keys. */
import assert from "node:assert/strict";
import { applyWordEdits, distinctWordTimings, naturalCase, wordEditKey } from "../utils/caption-grouping";

const words = [
  { start: 65.84, end: 66.1, value: "work." },
  { start: 67.08, end: 67.08, value: "One" },
  { start: 67.08, end: 67.08, value: "of" },
  { start: 67.08, end: 67.08, value: "the" },
  { start: 67.5, end: 67.9, value: "best." },
  { start: 70, end: 70.4, value: "Again" },
  { start: 70, end: 70.4, value: "Again" }, // exact duplicate (chunk overlap)
  { start: 71, end: 71.3, value: "a" },
  { start: 71, end: 71.3, value: "b" }, // shared key, different words
];
const out = distinctWordTimings(words);
assert.equal(out.length, 8, "only the exact duplicate goes");
const keys = out.map(wordEditKey);
assert.equal(new Set(keys).size, keys.length, "every word has its own key");
assert.ok(out.every((w) => w.end > w.start), "every word has a duration");
assert.deepEqual(out.map((w) => w.value), ["work.", "One", "of", "the", "best.", "Again", "a", "b"], "order kept");
assert.equal(wordEditKey(out[0]), "65.84-66.1", "a normal word keeps its key");
assert.equal(wordEditKey(out[4]), "67.5-67.9");
assert.ok(out[3].end <= 67.5 + 1e-9, "a run fits before the next word");
assert.equal(out[1].legacyKey, "67.08-67.08", "the run's first word keeps its old key");
assert.deepEqual(distinctWordTimings(out).map(wordEditKey), keys, "running it twice changes nothing");

// Edits: by the new key, by the old shared key, and on a normal word
const edited = applyWordEdits(words, { [wordEditKey(out[2])]: "uh", "67.08-67.08": "Two", "65.84-66.1": "job." });
assert.deepEqual(edited.map((w) => w.value), ["job.", "Two", "uh", "the", "best.", "Again", "a", "b"]);
// Shouted lines: sentence case, "I" kept, lone acronyms kept, edits untouched
const shout = (text: string) => text.split(" ").map((value, i) => ({ start: i, end: i + 0.5, value }));
const said = (text: string) => naturalCase(shout(text)).map((w) => w.value).join(" ");
assert.equal(said("he doesn't hurt! PUT IT DOWN NOW. PUT IT DOWN NOW."), "he doesn't hurt! Put it down now. Put it down now.");
assert.equal(said("BACK IT AWAY FROM ME, MAN, OKAY? I'M ASKING."), "Back it away from me, man, okay? I'm asking.");
assert.equal(said("so people here. YOU CAN'T TAKE MY BIKE. It's my bike."), "so people here. You can't take my bike. It's my bike.");
assert.equal(said("Call the FBI now."), "Call the FBI now.");
assert.equal(said("I think so"), "I think so");
const kept = applyWordEdits(shout("PUT IT DOWN"), { "1-1.5": "IT" });
assert.deepEqual(kept.map((w) => w.value), ["Put", "IT", "down"], "a word the producer typed keeps their case");
console.log("word-timings: 19 checks passed");
