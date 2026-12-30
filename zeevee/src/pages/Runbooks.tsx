import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { MarkdownText } from "@/components/editor/iq-agent/MarkdownText";
import { scopeLabelOf } from "@/lib/runbooks";
import {
  createRunbook,
  getRunbook,
  listRunbooks,
  publishRunbookVersion,
  runbookError,
  saveRunbookVersion,
  type CutSettings,
  type RunbookEntry,
  type RunbookScope,
  type RunbookVersion,
  rewriteTitleRunbook,
  type TitleGuide,
} from "@/services/api";

const SCOPE_ORDER = { global: 0, category: 1, series: 2, asset: 3 } as const;

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function mmss(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;
}

/** The settings, in words, for the ones that change a cut most. */
function SettingsSummary({ s }: { s: Partial<CutSettings> }) {
  const rows: Array<[string, string]> = [];
  if (s.scene) rows.push(["Scene length", `${mmss(s.scene.min)}–${mmss(s.scene.max)}, aiming for ${mmss(s.scene.aim)}`]);
  if (s.openingScenes?.length)
    rows.push(["Opening scenes", s.openingScenes.map((w, i) => `Scene ${i + 1}: ${mmss(w.min)}–${mmss(w.max)} (hook counts ${w.hookWeight}×)`).join("; ")]);
  if (s.firstHookWithinSec != null) rows.push(["Scene 1's first hook", `within ${s.firstHookWithinSec} s`]);
  if (s.leadInMaxSec != null) rows.push(["Before the first line", `up to ${s.leadInMaxSec} s, unless there's a reason`]);
  if (s.keepLevels?.length)
    rows.push(["Keep levels", s.keepLevels.map((l) => `${l.name} ${Math.round(l.min * 100)}–${Math.round(l.max * 100)}%`).join(" · ")]);
  if (s.suggestedLevel)
    rows.push(["Suggested level", Object.entries(s.suggestedLevel).map(([k, v]) => `${k} ${v}`).join(" · ")]);
  if (typeof s.defaultLevel === "number") rows.push(["Keep level", `Level ${s.defaultLevel} unless the producer picks another`]);
  const bs = s.breakScores as { hook?: number } | undefined;
  if (typeof s.guideCliffhangerBonus === "number" || (bs?.hook ?? 0) > 10)
    rows.push(["Cliffhangers", "Every part should end right before an answer; a real cliffhanger outranks hitting the length"]);
  if (!rows.length) return <p className="text-sm text-muted-foreground">No settings of its own; it uses the general runbook's.</p>;
  return (
    <dl className="grid grid-cols-[180px_1fr] gap-x-4 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Runbooks: the method each job follows, as data. Every edit is a new
 * version; a version runs only once it's live. A runbook for a kind of title
 * or a single title overrides the general one only where it says so.
 */
export default function Runbooks() {
  const [list, setList] = useState<RunbookEntry[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState<RunbookVersion | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Editor fields
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [settingsText, setSettingsText] = useState("{}");
  const [note, setNote] = useState("");
  const [scopeKind, setScopeKind] = useState<"category" | "asset">("category");
  const [scopeValue, setScopeValue] = useState("");

  const refresh = useCallback(async () => {
    const res = await listRunbooks();
    setList(res.runbooks);
    setCategories(res.categories.filter((c) => c !== "sports"));
    return res.runbooks;
  }, []);

  useEffect(() => {
    refresh()
      .then((rb) => setSelected((s) => s ?? rb[0]?.id ?? null))
      .catch((e) => setError(runbookError(e)));
  }, [refresh]);

  const entry = list.find((r) => r.id === selected) ?? null;

  const openVersion = useCallback(async (id: string, v?: number) => {
    setError(null);
    try {
      const res = await getRunbook(id, v);
      setVersion(res.version);
    } catch (e) {
      setError(runbookError(e));
    }
  }, []);

  useEffect(() => {
    if (selected) void openVersion(selected);
    setEditing(false);
  }, [selected, openVersion]);

  const sorted = useMemo(() => [...list].sort((a, b) => SCOPE_ORDER[a.scope.kind] - SCOPE_ORDER[b.scope.kind] || a.name.localeCompare(b.name)), [list]);

  const startEdit = () => {
    if (!entry || !version) return;
    setName(entry.name);
    setBody(version.body);
    setSettingsText(JSON.stringify(version.settings, null, 2));
    setNote("");
    setEditing(true);
    setCreating(false);
  };

  const startCreate = () => {
    const general = list.find((r) => r.scope.kind === "global");
    setName("");
    setBody("");
    setSettingsText("{}");
    setNote("");
    setScopeKind("category");
    setScopeValue(categories[0] ?? "movie");
    setCreating(true);
    setEditing(false);
    if (general && !version) void openVersion(general.id);
  };

  const parsedSettings = (): Partial<CutSettings> | null => {
    try {
      const v = JSON.parse(settingsText || "{}");
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
      return v as Partial<CutSettings>;
    } catch {
      setError("Settings must be valid JSON (an object).");
      return null;
    }
  };

  const save = async (publish: boolean) => {
    if (!entry) return;
    const settings = parsedSettings();
    if (!settings) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await saveRunbookVersion(entry.id, { body, settings, note, name, publish });
      await refresh();
      const latest = Math.max(...updated.versions.map((v) => v.version));
      await openVersion(entry.id, latest);
      setEditing(false);
    } catch (e) {
      setError(runbookError(e));
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const settings = parsedSettings();
    if (!settings) return;
    const scope: RunbookScope = scopeKind === "category" ? { kind: "category", value: scopeValue } : { kind: "asset", value: scopeValue.trim() };
    setBusy(true);
    setError(null);
    try {
      const made = await createRunbook({ name, scope, body, settings, note });
      await refresh();
      setSelected(made.id);
      setCreating(false);
    } catch (e) {
      setError(runbookError(e));
    } finally {
      setBusy(false);
    }
  };

  const makeLive = async (v: number | null) => {
    if (!entry) return;
    setBusy(true);
    setError(null);
    try {
      await publishRunbookVersion(entry.id, v);
      await refresh();
    } catch (e) {
      setError(runbookError(e));
    } finally {
      setBusy(false);
    }
  };
  const [notice, setNotice] = useState<string | null>(null);
  const rewrite = async (assetId: string) => {
    if (!assetId) return;
    setBusy(true);
    setError(null);
    try {
      await rewriteTitleRunbook(assetId);
      setNotice("Rewriting this title's runbook from its script. It takes a minute or two; reload to see the new version.");
    } catch (e) {
      setError(runbookError(e));
    } finally {
      setBusy(false);
    }
  };


  return (
    <div className="mx-auto flex w-full max-w-7xl gap-8 px-6 py-8">
      <aside className="w-72 shrink-0 space-y-4">
        <div>
          <h1 className="text-xl font-semibold">Runbooks</h1>
          <p className="mt-1 text-sm text-muted-foreground">How cuts are made. Edits are versioned; a version only runs once it's live.</p>
        </div>
        <ul className="space-y-1">
          {sorted.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => {
                  setSelected(r.id);
                  setCreating(false);
                }}
                className={cn("w-full rounded-lg px-3 py-2 text-left hover:bg-muted", selected === r.id && !creating && "bg-muted")}
              >
                <span className="block text-sm font-medium">{r.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {scopeLabelOf(r.scope)} · {r.liveVersion ? `v${r.liveVersion} live` : "off"}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <Button variant="ghost" onClick={startCreate} className="w-full justify-start">
          <Plus className="mr-1.5 h-4 w-4" />
          New runbook for a kind of title
        </Button>
      </aside>

      <main className="min-w-0 flex-1 space-y-5">
        {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm">{error}</p>}
        {notice && <p className="rounded-lg border border-border bg-muted/40 px-4 py-2 text-sm">{notice}</p>}

        {creating ? (
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">New runbook</h2>
            <p className="text-sm text-muted-foreground">
              It applies on top of the general runbook: its text is read after the general one, and its settings replace only the ones it names.
            </p>
            <div className="grid grid-cols-[180px_1fr] items-center gap-3 text-sm">
              <label htmlFor="rb-name" className="text-muted-foreground">Name</label>
              <Input id="rb-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Reality cut" />
              <span className="text-muted-foreground">Applies to</span>
              <div className="flex gap-2">
                <select
                  className="rounded-md border border-border bg-card px-2 py-1.5"
                  value={scopeKind}
                  onChange={(e) => setScopeKind(e.target.value as "category" | "asset")}
                >
                  <option value="category">A kind of title</option>
                  <option value="asset">One title (asset id)</option>
                </select>
                {scopeKind === "category" ? (
                  <select className="rounded-md border border-border bg-card px-2 py-1.5" value={scopeValue} onChange={(e) => setScopeValue(e.target.value)}>
                    {categories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input value={scopeValue} onChange={(e) => setScopeValue(e.target.value)} placeholder="Asset id" />
                )}
              </div>
            </div>
            <Editors body={body} setBody={setBody} settingsText={settingsText} setSettingsText={setSettingsText} note={note} setNote={setNote} settingsHint='Only what changes for these titles, e.g. {"scene": {"max": 150}, "suggestedLevel": {"tv": 4}}' />
            <div className="flex gap-2">
              <Button onClick={() => void create()} disabled={busy || !name.trim() || !scopeValue.trim()}>
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                Save as a draft
              </Button>
              <Button variant="ghost" onClick={() => setCreating(false)}>
                Cancel
              </Button>
            </div>
          </section>
        ) : entry && version ? (
          <>
            <header className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">{entry.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {scopeLabelOf(entry.scope)} · showing v{version.version}
                  {version.version === entry.liveVersion ? " (live)" : entry.liveVersion ? `, live is v${entry.liveVersion}` : ", none live"}
                </p>
              </div>
              {!editing && (
                <div className="flex shrink-0 gap-2">
                  {version.version !== entry.liveVersion && (
                    <Button variant="ghost" onClick={() => void makeLive(version.version)} disabled={busy}>
                      Make v{version.version} live
                    </Button>
                  )}
                  {entry.scope.kind !== "global" && entry.liveVersion && (
                    <Button variant="ghost" onClick={() => void makeLive(null)} disabled={busy}>
                      Switch off
                    </Button>
                  )}
                  {entry.scope.kind === "asset" && (
                    <Button variant="ghost" onClick={() => void rewrite(entry.scope.kind === "asset" ? entry.scope.value : "")} disabled={busy}>
                      Rewrite from the script
                    </Button>
                  )}
                  <Button onClick={startEdit}>Edit</Button>
                </div>
              )}
            </header>

            {editing ? (
              <section className="space-y-4">
                <div className="grid grid-cols-[180px_1fr] items-center gap-3 text-sm">
                  <label htmlFor="rb-name-edit" className="text-muted-foreground">Name</label>
                  <Input id="rb-name-edit" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <Editors
                  body={body}
                  setBody={setBody}
                  settingsText={settingsText}
                  setSettingsText={setSettingsText}
                  note={note}
                  setNote={setNote}
                  settingsHint={entry.scope.kind === "global" ? "Every number the cut uses. Checked before saving." : "Only the settings this runbook changes."}
                />
                <div className="flex gap-2">
                  <Button onClick={() => void save(true)} disabled={busy}>
                    {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                    Save and make live
                  </Button>
                  <Button variant="ghost" onClick={() => void save(false)} disabled={busy}>
                    Save as a draft
                  </Button>
                  <Button variant="ghost" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                </div>
              </section>
            ) : (
              <>
                {version.guide && <GuideView guide={version.guide} />}
                <section className="space-y-3 rounded-xl border border-border p-5">
                  <h3 className="text-sm font-semibold">Settings the cut uses</h3>
                  <SettingsSummary s={version.settings} />
                </section>
                <section className="rounded-xl border border-border p-6">
                  <MarkdownText className="max-w-3xl [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mb-2 [&_h2]:mt-6 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:font-semibold">{version.body || "_No text of its own._"}</MarkdownText>
                </section>
              </>
            )}

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Versions</h3>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {[...entry.versions].reverse().map((v) => (
                  <li key={v.version} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <button type="button" className="font-medium hover:underline" onClick={() => void openVersion(entry.id, v.version)}>
                      v{v.version}
                    </button>
                    {v.version === entry.liveVersion && <span className="rounded bg-brand-500/15 px-1.5 text-xs text-brand-700 dark:text-brand-300">Live</span>}
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{v.note}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{when(v.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </section>
          </>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        )}
      </main>
    </div>
  );
}

/** One title's read: who it's about, the parts kept and dropped, and where parts end. */
function GuideView({ guide }: { guide: TitleGuide }) {
  return (
    <section className="space-y-4 rounded-xl border border-border p-5 text-sm">
      <h3 className="text-sm font-semibold">This title's read</h3>
      {guide.focus.length > 0 && (
        <p>
          <span className="text-muted-foreground">About: </span>
          {guide.focus.map((f) => f.name).join(", ")}
        </p>
      )}
      <div className="space-y-1.5">
        <h4 className="font-medium">Parts</h4>
        <ul className="space-y-1">
          {guide.parts.map((p) => (
            <li key={`${p.firstUnit}-${p.label}`} className={p.keep ? "" : "text-muted-foreground line-through decoration-1"}>
              <span className="font-medium">{p.label}</span> ({p.firstUnit}–{p.lastUnit}, pull {p.pull}/5){p.keep ? "" : ", dropped"}: {p.why}
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-1.5">
        <h4 className="font-medium">Where parts end ({guide.cliffhangers.length})</h4>
        <p className="text-xs text-muted-foreground">Each part ends right before one of these lines; the next part opens on it.</p>
        <ul className="space-y-1">
          {guide.cliffhangers.map((c) => (
            <li key={c.sentence}>
              <span className="tabular-nums text-muted-foreground">{c.time != null ? mmss(c.time) : c.sentence}</span>{" "}
              {c.text ? <q>{c.text}</q> : c.sentence} <span className="text-muted-foreground">({"●".repeat(c.strength)}{"○".repeat(5 - c.strength)}) {c.why}</span>
            </li>
          ))}
        </ul>
      </div>
      {guide.mustKeep.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="font-medium">Must keep</h4>
          <ul className="space-y-1">
            {guide.mustKeep.map((m) => (
              <li key={m.unit}>
                <span className="text-muted-foreground">{m.unit}</span> {m.why}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Editors({
  body,
  setBody,
  settingsText,
  setSettingsText,
  note,
  setNote,
  settingsHint,
}: {
  body: string;
  setBody: (v: string) => void;
  settingsText: string;
  setSettingsText: (v: string) => void;
  note: string;
  setNote: (v: string) => void;
  settingsHint: string;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor="rb-body" className="text-sm font-medium">The runbook (what Qlio Studio reads)</label>
        <textarea
          id="rb-body"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          className="h-[420px] w-full resize-y rounded-lg border border-border bg-card px-4 py-3 font-mono text-[13px] leading-relaxed focus:border-brand-400 focus:outline-none"
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="rb-settings" className="text-sm font-medium">Settings (what the code reads)</label>
        <p className="text-xs text-muted-foreground">{settingsHint}</p>
        <textarea
          id="rb-settings"
          value={settingsText}
          onChange={(e) => setSettingsText(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          spellCheck={false}
          className="h-64 w-full resize-y rounded-lg border border-border bg-card px-4 py-3 font-mono text-[12px] leading-relaxed focus:border-brand-400 focus:outline-none"
        />
      </div>
      <div className="grid grid-cols-[180px_1fr] items-center gap-3 text-sm">
        <label htmlFor="rb-note" className="text-muted-foreground">What changed</label>
        <Input id="rb-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="One line for the version history" />
      </div>
    </div>
  );
}
