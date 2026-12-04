// Import and export of the user's data in three formats:
// - JSON: Platlot backup (rows + photos), or the HTML prototype's backup;
// - SQL: INSERT statements (Platlot export);
// - CSV: the table export, or any CSV with known column names.
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { GridSpec } from "@/grid/model";
import { buildJsonBackup, buildSqlBackup, isBackup, restoreRows, rowsFromSql } from "@/import/backup";
import { csvRecords, headerMap, parseCsv } from "@/import/csv";
import { importPrototypeBackup, importRecords, type ImportReport } from "@/import/prototype";
import { LANGUAGES } from "@/lib/i18n";

export type TransferFormat = "json" | "sql" | "csv";

const ACCEPT: Record<TransferFormat, string> = {
  json: "application/json,.json",
  sql: ".sql,application/sql,text/plain",
  csv: ".csv,text/csv",
};

export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const today = () => new Date().toISOString().slice(0, 10);

export function formatOf(name: string): TransferFormat | null {
  const ext = name.toLowerCase().split(".").pop();
  return ext === "json" || ext === "sql" || ext === "csv" ? ext : null;
}

export function useDataTransfer(grid: GridSpec) {
  const { db, repo, refs, blobs, notifyChanged } = useApp();
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (name: string, job: () => Promise<void>) => {
    setBusy(true);
    const progress = toast.loading(t("import.working", { name }));
    try {
      await job();
    } catch (e) {
      console.error(name, e);
      toast.error(t("import.failed", { name, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      toast.dismiss(progress);
      setBusy(false);
    }
  };

  const importFile = (file: File) =>
    run(file.name, async () => {
      const format = formatOf(file.name);
      const text = await file.text();
      let result: ImportReport;
      if (format === "json") {
        const data: unknown = JSON.parse(text);
        result = isBackup(data) ? await restoreRows(data.entities, { repo, blobs }, data.blobs) : await importPrototypeBackup(data, { repo, refs, blobs });
      } else if (format === "sql") {
        result = await restoreRows(await rowsFromSql(db, text), { repo, blobs });
      } else if (format === "csv") {
        const ts = LANGUAGES.map((l) => i18n.getFixedT(l.code));
        const { records, unknown } = csvRecords(parseCsv(text), headerMap(grid, ts));
        result = await importRecords(records, { repo, refs, blobs });
        if (unknown.length) result.warnings.unshift({ index: -1, cadastre: "", reason: t("import.unknown_columns", { columns: unknown.join(", ") }) });
      } else {
        throw new Error(t("drop.unsupported", { name: file.name }));
      }
      notifyChanged();
      toast.success(importSummary(t, result));
      if (result.skipped.length || result.warnings.length) setReport(result);
    });

  const pickFile = (format: TransferFormat) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ACCEPT[format];
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void importFile(file);
    };
    input.click();
  };

  const exportJson = () =>
    run("platlot.json", async () => {
      const backup = await buildJsonBackup(repo, blobs);
      download(new Blob([JSON.stringify(backup, null, 1)], { type: "application/json" }), `platlot_${today()}.json`);
    });
  const exportSql = () =>
    run("platlot.sql", async () => {
      download(new Blob([await buildSqlBackup(repo)], { type: "application/sql" }), `platlot_${today()}.sql`);
    });

  return { pickFile, importFile, exportJson, exportSql, report, clearReport: () => setReport(null), busy };
}

/**
 * "Імпортовано: 2, оновлено: 1, уже актуальні: 23": only the counts that are
 * not zero. Records that are already up to date are not "skipped": skipped
 * means a record could not be imported.
 */
export function importSummary(t: TFunction, r: ImportReport): string {
  const counts = { imported: r.imported, updated: r.updated ?? 0, unchanged: r.unchanged ?? 0, skipped: r.skipped.length };
  if (!counts.imported && !counts.updated && !counts.skipped) {
    return counts.unchanged ? t("import.all_current", { count: counts.unchanged }) : t("import.nothing_new");
  }
  const parts = Object.entries(counts)
    .filter(([key, n]) => n || key === "imported")
    .map(([key, n]) => t(`import.part.${key}`, { count: n }));
  return `${parts.join(", ")}.`;
}

export function ImportReportDialog({ report, onClose }: { report: ImportReport | null; onClose: () => void }) {
  const { t } = useTranslation();
  const sections = [
    { title: t("import.skipped_title"), items: report?.skipped ?? [], tone: "text-destructive" },
    { title: t("import.warnings_title"), items: report?.warnings ?? [], tone: "text-amber-700 dark:text-amber-400" },
  ].filter((s) => s.items.length);
  return (
    <Dialog open={Boolean(report)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {report && importSummary(t, report)}
          </DialogTitle>
          <DialogDescription className="sr-only">{t("action.import")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] space-y-4 overflow-y-auto text-sm">
          {sections.map((s) => (
            <section key={s.title}>
              <h3 className={`mb-1.5 font-medium ${s.tone}`}>{s.title}</h3>
              <ul className="divide-y rounded-md border">
                {s.items.map((i, n) => (
                  <li key={`${i.index}-${n}`} className="flex gap-3 px-3 py-2">
                    {i.index >= 0 && <span className="w-8 shrink-0 text-muted-foreground tabular-nums">#{i.index + 1}</span>}
                    {i.cadastre && <span className="w-48 shrink-0 font-mono text-xs">{i.cadastre}</span>}
                    <span>{i.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>OK</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
