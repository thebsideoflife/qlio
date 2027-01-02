/**
 * The Narrative IQ story map as one picture for the export package: the
 * title's whole runtime as story units coloured by feel, the acts above, the
 * cut's parts bracketed below, the main characters' lanes, and each part
 * with the story it carries. Built as SVG here; `storyMapPng` rasterises it.
 */
import type { StoryMap } from "./types";

export interface StoryImagePart {
  n: number;
  start: number;
  end: number;
  title: string;
}

const FEEL: Record<string, { color: string; label: string }> = {
  warm: { color: "#ECBC6C", label: "Warm" },
  funny: { color: "#F6DDB0", label: "Funny" },
  tense: { color: "#FF6A33", label: "Tense" },
  provocative: { color: "#C2557A", label: "Provocative" },
  dark: { color: "#7A2E22", label: "Dark" },
  low_key: { color: "#57534E", label: "Low-key" },
};
const LANE_COLORS = ["#FF8559", "#ECBC6C", "#7FB7A8", "#C2557A", "#9C9BD4", "#D9A458"];

const BG = "#15120F";
const INK = "#F4EFE8";
const MUTED = "#A8A096";
const RULE = "#3A342E";
const GOLD = "#ECBC6C";

const W = 1600;
const PAD = 64;
const LABEL_W = 170;
const TRACK_X = PAD + LABEL_W;
const TRACK_W = W - PAD - TRACK_X;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** Greedy word wrap by an approximate glyph width (Inter: ~0.53 em). */
export function wrap(text: string, size: number, width: number, maxLines: number): string[] {
  const per = Math.max(8, Math.floor(width / (size * 0.53)));
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if ((line ? line.length + 1 : 0) + word.length > per) {
      if (line) lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && text.length > lines.join(" ").length + 1) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, "") + "…";
  }
  return lines;
}

function text(x: number, y: number, s: string, size: number, fill: string, weight = 400, anchor = "start"): string {
  return `<text x="${x}" y="${y}" font-family="Inter" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
}

export function storyMapSvg(params: { map: StoryMap; title: string; parts: StoryImagePart[] }): string {
  const { map } = params;
  const duration = Math.max(1, map.duration || map.units.at(-1)?.outerEnd || 1);
  const x = (t: number) => TRACK_X + (Math.min(Math.max(t, 0), duration) / duration) * TRACK_W;
  const out: string[] = [];
  let y = PAD;

  // Header
  out.push(text(PAD, y + 16, "NARRATIVE IQ", 16, GOLD, 600));
  y += 64;
  out.push(text(PAD, y, params.title, 44, INK, 700));
  y += 22;
  for (const line of wrap(map.logline || "", 22, W - 2 * PAD, 2)) {
    y += 32;
    out.push(text(PAD, y, line, 22, MUTED));
  }
  const kept = params.parts.reduce((a, p) => a + (p.end - p.start), 0);
  y += 40;
  out.push(
    text(
      PAD,
      y,
      [
        `Runtime ${clock(duration)}`,
        `${map.units.length} story units`,
        params.parts.length ? `${params.parts.length} parts in this cut, ${clock(kept)} (${Math.round((kept / duration) * 100)}%)` : "",
      ]
        .filter(Boolean)
        .join("   |   "),
      18,
      INK,
      500,
    ),
  );

  // Acts above the track
  y += 56;
  for (const act of map.acts ?? []) {
    const x0 = x(act.start);
    const x1 = x(act.end);
    out.push(`<line x1="${x0}" y1="${y - 18}" x2="${x0}" y2="${y + 4}" stroke="${RULE}" stroke-width="2"/>`);
    const room = x1 - x0 - 12;
    if (room > 60) out.push(text(x0 + 8, y, wrap(act.title, 15, room, 1)[0] ?? "", 15, MUTED, 500));
  }

  // Story units by feel
  y += 16;
  const trackTop = y;
  out.push(text(PAD, y + 36, "Story", 16, MUTED, 600));
  for (const u of map.units) {
    const x0 = x(u.outerStart);
    const w = Math.max(1, x(u.outerEnd) - x0 - 1);
    const h = 18 + Math.round(((u.strength || 3) / 5) * 38);
    out.push(`<rect x="${x0.toFixed(1)}" y="${trackTop + 56 - h}" width="${w.toFixed(1)}" height="${h}" rx="2" fill="${(FEEL[u.feel] ?? FEEL.low_key).color}"/>`);
  }
  y += 56;

  // The cut's parts
  y += 14;
  out.push(text(PAD, y + 22, "This cut", 16, MUTED, 600));
  for (const p of params.parts) {
    const x0 = x(p.start);
    const x1 = x(p.end);
    out.push(`<rect x="${x0.toFixed(1)}" y="${y + 4}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="26" rx="4" fill="${GOLD}" fill-opacity="0.22" stroke="${GOLD}" stroke-width="1.5"/>`);
    if (x1 - x0 > 18) out.push(text((x0 + x1) / 2, y + 23, String(p.n), 14, INK, 700, "middle"));
  }
  y += 34;

  // Time ruler
  y += 10;
  const step = duration > 5400 ? 900 : duration > 2400 ? 600 : duration > 900 ? 300 : 60;
  for (let t = 0; t <= duration; t += step) {
    out.push(`<line x1="${x(t)}" y1="${y}" x2="${x(t)}" y2="${y + 8}" stroke="${RULE}" stroke-width="2"/>`);
    out.push(text(x(t), y + 28, clock(t), 14, MUTED, 400, "middle"));
  }
  y += 44;

  // Character lanes: the most present people
  const counts = new Map<string, number>();
  for (const u of map.units) for (const w of u.who ?? []) counts.set(w, (counts.get(w) ?? 0) + (u.outerEnd - u.outerStart));
  const people = (map.characters ?? [])
    .map((c) => c.name)
    .filter((n) => counts.has(n))
    .sort((a, b) => counts.get(b)! - counts.get(a)!)
    .slice(0, 6);
  if (people.length) {
    y += 20;
    out.push(`<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="${RULE}" stroke-width="1"/>`);
    y += 14;
    people.forEach((name, i) => {
      const top = y + i * 34;
      out.push(text(PAD, top + 20, wrap(name, 16, LABEL_W - 16, 1)[0] ?? name, 16, INK, 500));
      out.push(`<rect x="${TRACK_X}" y="${top + 8}" width="${TRACK_W}" height="16" rx="3" fill="#221D19"/>`);
      for (const u of map.units) {
        if (!(u.who ?? []).includes(name)) continue;
        const x0 = x(u.outerStart);
        out.push(`<rect x="${x0.toFixed(1)}" y="${top + 8}" width="${Math.max(1, x(u.outerEnd) - x0 - 1).toFixed(1)}" height="16" rx="2" fill="${LANE_COLORS[i % LANE_COLORS.length]}"/>`);
      }
    });
    y += people.length * 34 + 10;
  }

  // Each part and the story it carries
  if (params.parts.length) {
    y += 24;
    out.push(`<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="${RULE}" stroke-width="1"/>`);
    y += 44;
    out.push(text(PAD, y, "Parts", 22, INK, 700));
    y += 18;
    const colW = (W - 2 * PAD - 40) / 2;
    const rows = Math.ceil(params.parts.length / 2);
    const rowH = 104;
    params.parts.forEach((p, i) => {
      const col = Math.floor(i / rows);
      const cx = PAD + col * (colW + 40);
      const cy = y + (i % rows) * rowH + 30;
      out.push(text(cx, cy, `${p.n}`, 26, GOLD, 700));
      out.push(text(cx + 44, cy - 2, wrap(p.title || `Part ${p.n}`, 20, colW - 150, 1)[0] ?? "", 20, INK, 600));
      out.push(text(cx + colW, cy - 2, `at ${clock(p.start)}, ${clock(p.end - p.start)} long`, 15, MUTED, 400, "end"));
      const covered = map.units.filter((u) => u.end > p.start + 1 && u.start < p.end - 1).map((u) => u.title);
      wrap(covered.join("  /  "), 15, colW - 44, 2).forEach((line, k) => out.push(text(cx + 44, cy + 26 + k * 22, line, 15, MUTED)));
    });
    y += rows * rowH + 10;
  }

  // Legend
  y += 30;
  let lx = PAD;
  for (const f of Object.values(FEEL)) {
    out.push(`<rect x="${lx}" y="${y - 13}" width="16" height="16" rx="3" fill="${f.color}"/>`);
    out.push(text(lx + 24, y, f.label, 15, MUTED));
    lx += 24 + f.label.length * 8.5 + 28;
  }
  out.push(text(lx + 12, y, "Bar height: how strong the moment is", 15, MUTED));
  out.push(text(W - PAD, y, "Qlio", 18, GOLD, 700, "end"));
  y += PAD - 10;

  const H = Math.ceil(y);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${BG}"/>${out.join("")}</svg>`;
}
