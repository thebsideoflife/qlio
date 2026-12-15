/**
 * Signal 2: a written rubric, scored by Claude. It reads the brief, the story
 * (Story Map when there is one), and every segment's dialogue with the lines
 * just before and after it, so it can tell whether a segment opens on a line
 * a viewer can enter on and ends where the beat lands.
 *
 * Scores are 1–5 per criterion. They are for comparing pipeline versions on
 * the same titles, not absolute truth: spot-check them by eye.
 */
import { SPORELABS_SONNET_MODEL, sporelabsChatCompletions } from "../sporelabs";

export const RUBRIC_VERSION = "rubric-1.0.1";

export const RUBRIC_CRITERIA = ["openings", "endings", "story", "selection", "brief_fit"] as const;
export type RubricCriterion = (typeof RUBRIC_CRITERIA)[number];

export const RUBRIC_SYSTEM = `You are a senior editor reviewing a cut of a long video made for vertical viewing. You get the brief the cut was made to, the story of the source, and each segment of the cut with its dialogue and the lines just before and after it in the source. Context lines are labelled: "not in the cut" lines are what the viewer never hears; "also in segment N" lines belong to a neighbouring segment and are not repeats.

Score each criterion from 1 to 5, with one sentence of reason:

- openings: every segment opens on a line or action a viewer can enter on. Penalize opening on an answer to an unheard question, a dangling pronoun, "and so", or the tail of the previous scene.
- endings: every segment ends where its beat lands, on a finished thought. Penalize ending mid-sentence, before the payoff, or on the first line of the next scene.
- story: taken together, the segments tell the story the brief asks for. The spine is there, the order makes sense, nothing essential is missing.
- selection: the strongest moments are in, filler and repetition are out.
- brief_fit: format, runtime target, per-segment bounds and the producer's instructions are respected.

5 is what a top editor would deliver; 3 is usable with fixes; 1 is broken. Be strict and specific: these scores decide which version of the pipeline ships.

Also list the segments with problems (by number) and say what is wrong, and name the single most important fix.

Call submit_review once.`;

export const RUBRIC_TOOL = {
  name: "submit_review",
  description: "Submit the review, once.",
  input_schema: {
    type: "object",
    required: ["scores", "segmentIssues", "topFix"],
    properties: {
      scores: {
        type: "object",
        required: [...RUBRIC_CRITERIA],
        properties: Object.fromEntries(
          RUBRIC_CRITERIA.map((c) => [
            c,
            {
              type: "object",
              required: ["score", "reason"],
              properties: { score: { type: "integer", minimum: 1, maximum: 5 }, reason: { type: "string" } },
            },
          ]),
        ),
      },
      segmentIssues: {
        type: "array",
        items: {
          type: "object",
          required: ["segment", "issue"],
          properties: { segment: { type: "integer" }, issue: { type: "string" } },
        },
      },
      topFix: { type: "string" },
    },
  },
};

export interface ReviewLine {
  start: number;
  end: number;
  text: string;
}

export interface RubricInput {
  title: string;
  brief: unknown;
  story: string | null;
  segments: Array<{ start: number; end: number; title: string }>;
  lines: ReviewLine[];
}

export interface RubricResult {
  version: string;
  scores: Record<RubricCriterion, { score: number; reason: string }>;
  overall: number;
  segmentIssues: Array<{ segment: number; issue: string }>;
  topFix: string;
}

const t = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Each segment's dialogue, with two lines of context either side, marked. */
export function renderCutForReview(segments: RubricInput["segments"], lines: ReviewLine[]): string {
  const out: string[] = [];
  segments.forEach((seg, i) => {
    out.push(`### Segment ${i + 1}: "${seg.title}" (${t(seg.start)}–${t(seg.end)}, ${Math.round(seg.end - seg.start)}s)`);
    const inside = lines.filter((l) => l.end > seg.start + 0.1 && l.start < seg.end - 0.1);
    const before = lines.filter((l) => l.end <= seg.start + 0.1).slice(-2);
    const after = lines.filter((l) => l.start >= seg.end - 0.1).slice(0, 2);
    // Context that is itself in the cut is labelled, so it isn't read as a repeat
    const inSegment = (l: ReviewLine) => segments.findIndex((x, j) => j !== i && l.end > x.start + 0.1 && l.start < x.end - 0.1);
    const label = (l: ReviewLine, side: string) => {
      const j = inSegment(l);
      return j >= 0 ? `(${side}, also in segment ${j + 1})` : `(${side}, not in the cut)`;
    };
    for (const l of before) out.push(`  ${label(l, "before")} ${l.text}`);
    if (inside.length === 0) out.push("  [no dialogue in this segment]");
    for (const l of inside) {
      const cutOff = l.start < seg.start - 0.1 ? " [starts before the segment]" : l.end > seg.end + 0.1 ? " [runs past the segment]" : "";
      out.push(`  ${l.text}${cutOff}`);
    }
    for (const l of after) out.push(`  ${label(l, "after")} ${l.text}`);
    out.push("");
  });
  return out.join("\n");
}

export async function scoreCut(input: RubricInput): Promise<RubricResult> {
  const user = [
    `Title: ${input.title}`,
    `Brief: ${JSON.stringify(input.brief ?? {})}`,
    input.story ? `\n## The story of the source\n\n${input.story}` : "",
    `\n## The cut\n\n${renderCutForReview(input.segments, input.lines)}`,
  ].join("\n");
  const result = await sporelabsChatCompletions({
    model: process.env.SPORELABS_EVAL_MODEL || SPORELABS_SONNET_MODEL,
    messages: [
      { role: "system", content: RUBRIC_SYSTEM },
      { role: "user", content: user },
    ],
    tools: [{ type: "function", function: { name: RUBRIC_TOOL.name, description: RUBRIC_TOOL.description, parameters: RUBRIC_TOOL.input_schema } }],
    toolChoice: { type: "function", function: { name: RUBRIC_TOOL.name } },
    maxTokens: 3000,
    temperature: 0,
    timeoutMs: 180_000,
    attempts: 2,
  });
  const call = result.toolCalls.find((c) => c.function.name === RUBRIC_TOOL.name);
  if (!call) throw new Error("The reviewer gave no scores");
  const raw = JSON.parse(call.function.arguments) as {
    scores?: Record<string, { score?: number; reason?: string }>;
    segmentIssues?: Array<{ segment?: number; issue?: string }>;
    topFix?: string;
  };
  const scores = Object.fromEntries(
    RUBRIC_CRITERIA.map((c) => {
      const s = raw.scores?.[c];
      return [c, { score: Math.min(5, Math.max(1, Math.round(Number(s?.score) || 1))), reason: String(s?.reason ?? "").slice(0, 300) }];
    }),
  ) as RubricResult["scores"];
  const overall = RUBRIC_CRITERIA.reduce((sum, c) => sum + scores[c].score, 0) / RUBRIC_CRITERIA.length;
  return {
    version: RUBRIC_VERSION,
    scores,
    overall: Math.round(overall * 10) / 10,
    segmentIssues: (raw.segmentIssues ?? [])
      .filter((x) => Number.isInteger(x.segment))
      .map((x) => ({ segment: Number(x.segment), issue: String(x.issue ?? "").slice(0, 300) }))
      .slice(0, 30),
    topFix: String(raw.topFix ?? "").slice(0, 400),
  };
}
