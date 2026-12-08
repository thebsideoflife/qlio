/** Poster art: search queries from file names, and when a match is safe to auto-pick. */
import assert from "node:assert/strict";
import { confidentMatch, dialogueSample, isTmdbPosterUrl, matchIdentified, normalizeName, parseIdentifiedTitle, posterSearchQuery, type IdentifiedTitle, type PosterResult } from "../services/posterArt";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

check("file names become titles", () => {
  assert.deepEqual(posterSearchQuery("New_Girl_S01E02_1080p.mov"), { query: "New Girl", year: null });
  assert.deepEqual(posterSearchQuery("The.Long.Night.2019.mp4"), { query: "The Long Night", year: "2019" });
  assert.deepEqual(posterSearchQuery("Heat (1995) [Director's Cut]"), { query: "Heat", year: "1995" });
  assert.deepEqual(posterSearchQuery("Star Trek - The Next Generation 3x15"), { query: "Star Trek - The Next Generation", year: null });
  assert.equal(posterSearchQuery("City Derby — Full Match").query, "City Derby");
  assert.equal(posterSearchQuery("untitled_export_final_v3.mp4").query, "untitled export");
});
check("names compare without case, punctuation or a leading article", () => {
  assert.equal(normalizeName("The Office"), normalizeName("office"));
  assert.equal(normalizeName("Law & Order"), normalizeName("law and order"));
});
const r = (title: string, year: string | null, id = 1): PosterResult => ({ tmdbId: id, mediaType: "movie", title, year, posterUrl: `https://image.tmdb.org/t/p/w500/${id}.jpg` });
check("exact name auto-picks", () => assert.equal(confidentMatch("New Girl", null, [r("New Girl", "2011")])?.tmdbId, 1));
check("a near miss is never auto-picked", () => assert.equal(confidentMatch("New Girl", null, [r("New Girls", "2011")]), null));
check("the year decides between remakes", () => {
  const results = [r("Dune", "1984", 1), r("Dune", "2021", 2)];
  assert.equal(confidentMatch("Dune", "2021", results)?.tmdbId, 2);
  assert.equal(confidentMatch("Dune", null, results), null, "ambiguous without a year");
});
check("only TMDB images can be saved", () => {
  assert.ok(isTmdbPosterUrl("https://image.tmdb.org/t/p/w500/abc_DEF-1.jpg"));
  assert.ok(!isTmdbPosterUrl("https://evil.example.com/x.jpg"));
  assert.ok(!isTmdbPosterUrl("https://image.tmdb.org/t/p/w500/../x.jpg"));
});
const sopranos: IdentifiedTitle = { kind: "tv", name: "The Sopranos", year: "1999", confidence: "high", reason: "" };
const tv = (title: string, year: string | null, id: number): PosterResult => ({ ...r(title, year, id), mediaType: "tv" });
check("reads Claude's answer even with chatter around it", () => {
  const id = parseIdentifiedTitle('Sure.\n{"kind":"tv","name":"The Sopranos","year":"1999","confidence":"high","reason":"Paulie"}');
  assert.deepEqual({ ...id, reason: "" }, sopranos);
  assert.equal(parseIdentifiedTitle("no idea").confidence, "low");
});
check("an identified series finds its poster", () => {
  const results = [tv("The Sopranos", "1999", 1), r("The Many Saints of Newark", "2021", 2)];
  assert.equal(matchIdentified(sopranos, results)?.tmdbId, 1);
  assert.equal(matchIdentified({ ...sopranos, confidence: "low" }, results), null, "low confidence never picks");
  assert.equal(matchIdentified({ ...sopranos, kind: "movie" }, results), null, "wrong kind never picks");
});
check("the year separates a film from a series of the same name", () => {
  const results = [tv("Nashville", "2012", 3), r("Nashville", "1975", 4)];
  assert.equal(matchIdentified({ kind: "unknown", name: "Nashville", year: "1975", confidence: "medium", reason: "" }, results)?.tmdbId, 4);
  assert.equal(matchIdentified({ kind: "tv", name: "Nashville", year: null, confidence: "medium", reason: "" }, results)?.tmdbId, 3);
});
check("the dialogue sample is capped and reaches the middle", () => {
  const s = dialogueSample(Array.from({ length: 400 }, (_, i) => ({ text: `line ${i}` })), 500);
  assert.ok(s.length <= 500 && s.includes("line 200"));
});
console.log(`poster-art: ${checks} checks passed`);

