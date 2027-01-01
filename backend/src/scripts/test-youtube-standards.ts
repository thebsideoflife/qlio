import assert from "node:assert/strict";
import { DEFAULT_PUBLISH_OPTIONS, videoChecks, videoResource, youtubeLanguage } from "../services/youtube/metadata";

const meta = { segmentId: "s", aeo: { platforms: { youtube_shorts: { title: "They Came for the Moped", description: "The crowd turns on Matt.", hashtags: ["OperationRepo", "#repo man", "TrueTV"], tags: ["repo", "moped"] } } } } as never;
const short = videoResource({ sceneTitle: "Get Off the Bike", series: "Operation Repo", part: 3, total: 8, meta, options: DEFAULT_PUBLISH_OPTIONS, publishAt: null, isShort: true, language: "en" });
assert.equal((short.snippet.description.match(/#\w+/g) ?? []).length, 3, "three hashtags");
assert.ok(short.snippet.description.includes("#repoman"), "hashtags lose their spaces");
assert.equal(short.snippet.defaultLanguage, "en");
assert.equal(short.snippet.defaultAudioLanguage, "en");
assert.equal(short.status.containsSyntheticMedia, false);
assert.deepEqual(videoChecks(short, 150, true), []);
assert.match(videoChecks(short, 224, true)[0], /3:00/);
const long = videoResource({ sceneTitle: "x", series: "", part: 1, total: 1, meta, options: DEFAULT_PUBLISH_OPTIONS, publishAt: null, isShort: false });
assert.ok(!long.snippet.description.includes("#Shorts"), "no #Shorts: the rules use three hashtags");
assert.equal(youtubeLanguage("original", null), "en");
assert.equal(youtubeLanguage("es", null), "es");
console.log("youtube-standards: 10 checks passed");
