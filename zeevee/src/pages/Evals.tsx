import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { getEvalReport, listEvalReports, startEval, type EvalReport } from "@/services/api";

const pct = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const sec = (x: number | null | undefined) => (x == null ? "–" : `${x.toFixed(1)}s`);
const score = (x: number | null | undefined) => (x == null ? "–" : x.toFixed(1));
const CRITERIA = ["openings", "endings", "story", "selection", "brief_fit"] as const;
const CRITERIA_LABELS: Record<(typeof CRITERIA)[number], string> = {
  openings: "Openings",
  endings: "Endings",
  story: "Story",
  selection: "Selection",
  brief_fit: "Brief",
};

/**
 * How the cutting pipeline scores: what producers kept of each delivered cut,
 * and a rubric review, grouped by pipeline version so a change can be
 * compared with the baseline.
 */
export default function Evals() {
  const [reports, setReports] = useState<Awaited<ReturnType<typeof listEvalReports>>>([]);
  const [report, setReport] = useState<EvalReport | null>(null);
  const [rubric, setRubric] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await listEvalReports();
      setReports(list);
      return list;
    } catch {
      setError("Couldn't load reports.");
      return [];
    }
  }, []);

  const open = useCallback(async (id: string) => {
    try {
      setReport(await getEvalReport(id));
    } catch {
      setError("Couldn't load that report.");
    }
  }, []);

  useEffect(() => {
    void refresh().then((list) => list[0] && void open(list[0].reportId));
  }, [refresh, open]);

  // Poll a running report
  useEffect(() => {
    if (report?.status !== "running") return;
    const t = window.setTimeout(() => {
      void open(report.reportId);
      void refresh();
    }, 8000);
    return () => window.clearTimeout(t);
  }, [report, open, refresh]);

  const run = async () => {
    setStarting(true);
    setError(null);
    try {
      const id = await startEval({ rubric });
      await refresh();
      await open(id);
    } catch {
      setError("Couldn't start the evaluation.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-8 space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Pipeline evals</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            For every cut the IQ Editor delivered: how much the producer kept, and how a rubric review scores it. Compare a
            pipeline change with the baseline on the same titles.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Switch id="eval-rubric" checked={rubric} onCheckedChange={setRubric} />
            <Label htmlFor="eval-rubric" className="text-sm">
              Rubric review
            </Label>
          </div>
          <Button onClick={run} disabled={starting || report?.status === "running"}>
            {starting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Play className="mr-2 h-4 w-4" />}
            Run evaluation
          </Button>
        </div>
      </header>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {reports.length > 1 && (
        <nav className="flex flex-wrap gap-2" aria-label="Reports">
          {reports.map((r) => (
            <button
              key={r.reportId}
              type="button"
              onClick={() => void open(r.reportId)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs",
                report?.reportId === r.reportId ? "border-brand-500 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {new Date(r.createdAt).toLocaleString()}
            </button>
          ))}
        </nav>
      )}

      {!report ? (
        <p className="text-sm text-muted-foreground">No evaluations yet. Run one to score every delivered cut.</p>
      ) : report.status === "running" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-brand-500" /> Scoring every delivered cut. A rubric review takes a
          minute or so per cut.
        </p>
      ) : report.status === "failed" ? (
        <p className="text-sm text-red-600 dark:text-red-400">The evaluation failed: {report.error}</p>
      ) : report.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No delivered cuts found. Cuts appear here once the IQ Editor finishes a run.</p>
      ) : (
        <>
          <section className="space-y-3">
            <h2 className="text-sm font-semibold">By pipeline version</h2>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Version</th>
                    <th className="px-3 py-2 font-medium">Cuts</th>
                    <th className="px-3 py-2 font-medium" title="Delivered segments the producer kept (edited cuts only)">Kept</th>
                    <th className="px-3 py-2 font-medium" title="Time overlap of delivered and current cut (edited cuts only)">Agreement</th>
                    <th className="px-3 py-2 font-medium" title="Median distance kept edges moved">Edge moves</th>
                    <th className="px-3 py-2 font-medium">Rubric</th>
                    {CRITERIA.map((c) => (
                      <th key={c} className="px-3 py-2 font-medium">{CRITERIA_LABELS[c]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.groups.map((g) => (
                    <tr key={g.key} className="border-t border-border">
                      <td className="px-3 py-2 font-medium">{g.key}</td>
                      <td className="px-3 py-2 tabular-nums">{g.n}</td>
                      <td className="px-3 py-2 tabular-nums">{pct(g.keptRate)}</td>
                      <td className="px-3 py-2 tabular-nums">{pct(g.timeAgreement)}</td>
                      <td className="px-3 py-2 tabular-nums">{sec(g.medianEdgeMove)}</td>
                      <td className="px-3 py-2 tabular-nums font-medium">{score(g.rubricOverall)}</td>
                      {CRITERIA.map((c) => (
                        <td key={c} className="px-3 py-2 tabular-nums">{score(g.rubric[c])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-semibold">Every cut</h2>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {report.items.map((it) => (
                <li key={it.projectId} className="space-y-1.5 px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <Link to={`/editor/${it.projectId}`} className="text-sm font-medium hover:text-brand-500">
                      {it.title}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {it.promptVersion}
                      {it.usedStoryMap ? " with Story Map" : ""}, {it.segments} segments
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {it.comparison?.untouched
                      ? "Not edited by a producer yet."
                      : it.comparison
                        ? `Kept ${it.comparison.kept} of ${it.comparison.delivered}, dropped ${it.comparison.dropped}, added ${it.comparison.added}; agreement ${pct(it.comparison.timeAgreement)}; edges moved ${sec(it.comparison.medianEdgeMove)} (median).`
                        : ""}
                    {it.rubric ? ` Rubric ${it.rubric.overall.toFixed(1)}.` : ""}
                  </p>
                  {it.rubric?.topFix && <p className="text-xs">Top fix: {it.rubric.topFix}</p>}
                  {it.error && <p className="text-xs text-red-600 dark:text-red-400">{it.error}</p>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
