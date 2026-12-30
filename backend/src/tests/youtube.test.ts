/**
 * YouTube publishing: what goes into each video's title, description and tags
 * stays inside YouTube's limits; publish options are validated; schedules
 * space the series out; sign-in only returns to our own app.
 *
 * Run: npx tsx src/tests/youtube.test.ts
 */
import {
  parseOptions,
  publishAtFor,
  videoDescription,
  videoResource,
  videoTags,
  videoTitle,
  type PublishOptions,
} from "../services/youtube/metadata";
import { safeReturnTo } from "../services/youtube/oauth";
import { videoUrl } from "../services/youtube/job";
import type { StoredSegmentMetadata } from "../types/segment-metadata";

let checks = 0;
let failures = 0;
function assert(condition: boolean, message: string): void {
  checks++;
  if (!condition) {
    failures++;
    console.error(`  FAIL: ${message}`);
  }
}

const base: PublishOptions = {
  privacy: "private",
  schedule: { mode: "now" },
  playlist: { mode: "none" },
  madeForKids: false,
  categoryId: "1",
  titleStyle: "series",
};

// --- Titles ---
assert(videoTitle("The Stamps", "Charade", 3, "series") === "The Stamps | Charade, Part 3", "series title");
assert(videoTitle("The Stamps", "Charade", 3, "scene") === "The Stamps", "scene title");
assert(videoTitle("The Stamps", "Charade", 3, "search", "Who stole the stamps in Charade?") === "Who stole the stamps in Charade?", "search title");
assert(videoTitle("The Stamps", "Charade", 3, "search", null) !== "", "search title falls back when there's none");
const long = videoTitle("x".repeat(140), "Charade", 1, "series");
assert(long.length <= 100, `title capped at 100 (${long.length})`);
assert(!/[<>]/.test(videoTitle("<b>Bold</b> move", "A > B", 1, "series")), "no angle brackets in titles");

// --- Description and tags ---
const meta = {
  segmentId: "s1",
  descriptions: { short: "Short.", two_sentences: "Two. Sentences.", paragraph: "A paragraph about the scene <with> brackets." },
  tags: { mood: "tense", theme: "betrayal", tone: "wry" },
  aeo: {
    entities: { characters: ["Regina Lampert", "Peter Joshua"], cast: ["Audrey Hepburn", "Cary Grant"], locations: ["Paris"] },
    platforms: {
      youtube_shorts: { title: "t", description: "Regina finds the stamps.", hashtags: ["#Charade", "#AudreyHepburn", "#CaryGrant", "#Paris", "#Classic", "#Extra"], tags: ["charade 1963"], chapters: [] },
    },
  },
} as unknown as StoredSegmentMetadata;

const desc = videoDescription(meta, "Charade", 2, 10, true);
assert(desc.includes("Regina finds the stamps."), "Shorts description uses the Shorts package");
assert(desc.includes("Part 2 of 10"), "description names the part");
assert((desc.match(/#\w+/g) ?? []).length <= 5, "at most 5 hashtags");
assert(Buffer.byteLength(desc, "utf8") <= 5000, "description within 5,000 bytes");
const regularDesc = videoDescription(meta, "Charade", 2, 10, false);
assert(regularDesc.includes("Regina finds the stamps."), "regular video reuses the Shorts package when there's no YouTube one");
const plain = videoDescription({ descriptions: meta.descriptions } as unknown as StoredSegmentMetadata, "Charade", 2, 10, false);
assert(plain.includes("A paragraph about the scene"), "no package: falls back to the paragraph");
assert(!/[<>]/.test(plain), "no angle brackets in descriptions");
const huge = videoDescription({ descriptions: { paragraph: "é".repeat(6000) } } as unknown as StoredSegmentMetadata, "S", 1, 1, false);
assert(Buffer.byteLength(huge, "utf8") <= 5000, `multi-byte description trimmed by bytes (${Buffer.byteLength(huge, "utf8")})`);
assert(videoDescription(undefined, "Charade", 1, 1).length > 0, "description without metadata");

const tags = videoTags(meta, "Charade", true);
assert(tags.includes("Charade") && tags.includes("Audrey Hepburn"), "tags include series and cast");
assert(new Set(tags.map((t) => t.toLowerCase())).size === tags.length, "no duplicate tags");
assert(tags.join(",").length <= 500, "tags within 500 characters");
const many = videoTags({ aeo: { entities: { cast: Array.from({ length: 200 }, (_, i) => `Performer Number ${i}`) } } } as unknown as StoredSegmentMetadata, "S");
assert(many.join(",").length <= 500, `many tags still within 500 (${many.join(",").length})`);
assert(many.every((t) => t.length <= 30), "each tag at most 30 characters");

// --- Options ---
assert(parseOptions(base).ok, "plain options are valid");
assert(!parseOptions({ ...base, madeForKids: undefined }).ok, "made for kids is required");
assert(!parseOptions({ ...base, privacy: "secret" }).ok, "unknown privacy refused");
assert(!parseOptions({ ...base, schedule: { mode: "scheduled", startAt: new Date(Date.now() + 864e5).toISOString(), intervalHours: 0 } }).ok, "interval under an hour refused");
assert(!parseOptions({ ...base, schedule: { mode: "scheduled", startAt: "not a date", intervalHours: 24 } }).ok, "bad start time refused");
const unnamed = parseOptions({ ...base, playlist: { mode: "create", title: " " } });
assert(unnamed.ok && unnamed.value.playlist.mode === "none", "a playlist with no name means no playlist");
assert(!parseOptions(null).ok, "no options refused");

// --- Scheduling ---
const now = Date.parse("2027-01-01T00:00:00Z");
const sched: PublishOptions = { ...base, privacy: "public", schedule: { mode: "scheduled", startAt: "2027-01-02T17:00:00Z", intervalHours: 24 } };
assert(publishAtFor(sched, 0, now) === "2027-01-02T17:00:00.000Z", "part 1 at the start time");
assert(publishAtFor(sched, 2, now) === "2027-01-04T17:00:00.000Z", "part 3 two intervals later");
assert(publishAtFor(base, 0, now) === null, "publish now has no time");
assert(publishAtFor({ ...sched, schedule: { mode: "scheduled", startAt: "2027-01-01T00:02:00Z", intervalHours: 24 } }, 0, now) === null, "a time minutes away goes out now");

const scheduled = videoResource({ sceneTitle: "A", series: "S", part: 1, total: 2, meta, options: sched, publishAt: "2027-01-02T17:00:00.000Z", isShort: true });
assert(scheduled.status.privacyStatus === "private" && scheduled.status.publishAt === "2027-01-02T17:00:00.000Z", "scheduled scene uploads private with publishAt");
const now2 = videoResource({ sceneTitle: "A", series: "S", part: 1, total: 2, meta, options: { ...base, privacy: "unlisted" }, publishAt: null, isShort: true });
assert(now2.status.privacyStatus === "unlisted" && !now2.status.publishAt, "unscheduled scene uses the chosen privacy");
assert(now2.status.selfDeclaredMadeForKids === false, "made-for-kids is always declared");
assert(now2.snippet.categoryId === "1", "category passed through");

// --- Return addresses ---
assert(safeReturnTo("https://qlio-rouge.vercel.app/export/p1") !== null, "production app allowed");
assert(safeReturnTo("https://qlio-git-dev-qlio.vercel.app/export/p1?x=1") !== null, "dev preview allowed");
assert(safeReturnTo("http://localhost:5173/export/p1") !== null, "localhost allowed");
assert(safeReturnTo("https://qlio-evil.vercel.app/") === null, "someone else's Vercel app refused");
assert(safeReturnTo("https://evil.example.com/?u=https://qlio-rouge.vercel.app") === null, "other sites refused");
assert(safeReturnTo("javascript:alert(1)") === null, "scripts refused");
assert(safeReturnTo(42) === null, "non-strings refused");
process.env.YOUTUBE_RETURN_ORIGINS = "https://app.qlio.ai";
assert(safeReturnTo("https://app.qlio.ai/export/p1") !== null, "configured origin allowed");

// --- Links ---
assert(videoUrl("abc", true) === "https://www.youtube.com/shorts/abc", "Shorts link");
assert(videoUrl("abc", false) === "https://youtu.be/abc", "regular link");

console.log(`youtube: ${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
