import assert from "node:assert/strict";
import { buildSeriesMetadata } from "../services/youtube/seriesMetadata";

// The rules' worked example: Night of the Living Dead, Ep 8
const built = buildSeriesMetadata({
  titleName: "Night of the Living Dead",
  facts: { version: 1, ref: "movie/10331", kind: "movie", name: "Night of the Living Dead", year: "1968", genres: ["Horror", "Thriller"], directors: ["George A. Romero"], computedAt: "" },
  kindHint: "movie",
  logline: "Strangers barricade themselves in a farmhouse as the dead rise. They argue over how to survive the night. Not all of them will.",
  cast: [{ character: "Ben", performer: "Duane Jones" }, { character: "Barbra", performer: "Judith O'Dea" }],
  altSpellings: [{ from: "Barbara", to: "Barbra" }],
  leadCharacters: ["Ben", "Barbra"],
  vertical: true,
  parts: [
    { part: 1, sceneTitle: "They're Coming to Get You", durationSec: 150, characters: ["Barbra"], meta: { segmentId: "a", descriptions: { short: "Barbra and Johnny visit a cemetery when a stranger attacks." } } as never },
    { part: 8, sceneTitle: "No Way Out", durationSec: 170, characters: ["Ben", "Barbra"], meta: { segmentId: "b", descriptions: { short: "Ben needs a way out of the farmhouse, but Barbara can barely speak." } } as never },
  ],
});
const ep8 = built.parts[1];
assert.equal(ep8.title, "Ep 8: No Way Out | Night of the Living Dead");
const [l1, l2, tags] = ep8.description.split("\n\n");
assert.equal(l1, "Ben needs a way out of the farmhouse, but Barbara can barely speak in Night of the Living Dead.");
assert.equal(l2, "Duane Jones and Judith O'Dea star in George A. Romero's 1968 thriller movie, retold in vertical episodes by Qlio. Start with Ep 1 in the playlist.");
assert.equal(tags.split(" ").length, 3, "three hashtags");
assert.ok(tags.startsWith("#NightOfTheLivingDead #ClassicHorror"));
const ep1 = built.parts[0];
assert.equal(ep1.title, "Ep 1: They're Coming to Get You | Night of the Living Dead");
assert.ok(ep1.description.includes("Strangers barricade themselves"), "Ep 1 tells the whole story");
assert.ok(ep1.description.includes("Starting here with Ep 1."));
assert.ok(ep1.description.includes("horror classic"), "genre words vary across the series");
for (const t of ["night of the living dead", "night of the living dead 1968", "george a. romero", "george romero", "barbara"]) assert.ok(built.tags.includes(t), `tag ${t}`);
assert.equal(built.categoryId, "1");
assert.ok(!/https?:|www\./.test(built.parts.map((p) => p.description).join(" ")), "no links");
assert.deepEqual(ep8.checks, []);
console.log("youtube-series: 14 checks passed");
