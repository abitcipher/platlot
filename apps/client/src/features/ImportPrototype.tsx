import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { importPrototypeBackup, type ImportReport } from "@/import/prototype";

export function useImportPrototype() {
  const { repo, refs, blobs, notifyChanged } = useApp();
  const { t } = useTranslation();
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);

  const importFile = async (file: File) => {
    setBusy(true);
    try {
      const result = await importPrototypeBackup(JSON.parse(await file.text()), { repo, refs, blobs });
      notifyChanged();
      toast.success(t("import.done", { imported: result.imported, skipped: result.skipped.length }));
      if (result.skipped.length || result.warnings.length) setReport(result);
    } catch (e) {
      toast.error(t("import.failed", { name: file.name, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const pickFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void importFile(file);
    };
    input.click();
  };

  return { pickFile, importFile, report, clearReport: () => setReport(null), busy };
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
          <DialogTitle>{t("import.done", { imported: report?.imported ?? 0, skipped: report?.skipped.length ?? 0 })}</DialogTitle>
          <DialogDescription className="sr-only">{t("action.import")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] space-y-4 overflow-y-auto text-sm">
          {sections.map((s) => (
            <section key={s.title}>
              <h3 className={`mb-1.5 font-medium ${s.tone}`}>{s.title}</h3>
              <ul className="divide-y rounded-md border">
                {s.items.map((i) => (
                  <li key={`${i.index}-${i.reason}`} className="flex gap-3 px-3 py-2">
                    <span className="w-8 shrink-0 text-muted-foreground tabular-nums">#{i.index + 1}</span>
                    <span className="w-48 shrink-0 font-mono text-xs">{i.cadastre || "—"}</span>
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
