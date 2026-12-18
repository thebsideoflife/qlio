/** Character ↔ credit matching and the runbook's fame scale. */
import assert from "node:assert/strict";
import { castFits, fameIndex, matchCredit } from "../services/cast/fame";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

const cast = [
  { name: "Cary Grant", character: "Peter Joshua / Alexander Dyle / Adam Canfield / Brian Cruikshank", order: 0 },
  { name: "Audrey Hepburn", character: "Regina 'Reggie' Lampert", order: 1 },
  { name: "Walter Matthau", character: "Hamilton Bartholomew", order: 2 },
  { name: "James Coburn", character: "Tex Panthollow", order: 3 },
  { name: "Dominique Minot", character: "Sylvie Gaudel", order: 5 },
];

check("characters match their credit by shared name words", () => {
  assert.equal(matchCredit("Regina Lampert", cast)?.name, "Audrey Hepburn");
  assert.equal(matchCredit("Peter Joshua / Adam Canfield", cast)?.name, "Cary Grant");
  assert.equal(matchCredit("Hamilton Bartholomew", cast)?.name, "Walter Matthau");
  assert.equal(matchCredit("Sylvie", cast)?.name, "Dominique Minot");
});
check("a shared surname with a different first name is not a match", () => {
  assert.equal(matchCredit("Charles Lampert / Charles Voss", cast), null);
  assert.equal(matchCredit("Inspector Grandpierre", [{ name: "Jacques Marin", character: "Inspector Edouard Grandpierre", order: 4 }])?.name, "Jacques Marin");
});
check("a character nobody is credited as stays unmatched", () => {
  assert.equal(matchCredit("Jean-Louis", cast), null);
  assert.equal(matchCredit("Mr.", cast), null);
});
check("fame: 10,000 views is 0, 10 million is 100, log scale between", () => {
  assert.equal(fameIndex(10_000), 0);
  assert.equal(fameIndex(10_000_000), 100);
  assert.equal(fameIndex(316_228), 50);
  assert.equal(fameIndex(500), 0);
  assert.equal(fameIndex(50_000_000), 100);
});

check("a cast list only fits when the story's characters are credited in it", () => {
  assert.ok(castFits(["Regina Lampert", "Peter Joshua", "Sylvie", "Jean-Louis"], cast));
  const otherFilm = [{ name: "Someone", character: "Detective Mike Ross", order: 0 }, { name: "Else", character: "Anna", order: 1 }];
  assert.ok(!castFits(["Regina Lampert", "Peter Joshua", "Sylvie"], otherFilm), "a wrong poster can't lend its stars");
});
console.log(`cast: ${checks} checks passed`);
