import { Loader2, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { StoredRow } from "@/db/repository";
import { ValidationError } from "@/db/validation";
import { EntityForm, type FormData } from "@/forms/EntityForm";
import uischema from "@schemas/ui/parcel.form.json";

const ENTITY = "parcel";

export function ParcelEditor(props: {
  open: boolean;
  row: StoredRow | null;
  /** Prefilled values for a new parcel (e.g. a dropped cadastral number). */
  draft?: FormData;
  /** Shown under the title, e.g. "1 of 3" while going through dropped numbers. */
  note?: string;
  onClose: () => void;
}) {
  const { repo, notifyChanged } = useApp();
  const { t } = useTranslation();
  const [data, setData] = useState<FormData>({});
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverErrors, setServerErrors] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setData(props.row ? { ...props.row } : { currency: "USD", purpose_change_planned: false, photos: [], ...props.draft });
    setShowErrors(false);
    setServerErrors(null);
  }, [props.open, props.row, props.draft]);

  const save = async () => {
    setSaving(true);
    try {
      await repo.save(ENTITY, data);
      notifyChanged();
      toast.success(t("parcel.saved"));
      props.onClose();
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      setShowErrors(true);
      const unique = e.violations.filter((v) => v.keyword === "unique");
      setServerErrors(
        unique.length
          ? unique.map((v) => `${t(`field.${ENTITY}.${v.field}`)}: ${t("error.unique")}`).join("; ")
          : t("error.form"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={props.open} onOpenChange={(o) => !o && props.onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-3xl">
        <SheetHeader className="border-b px-6 py-4">
          <SheetTitle>{props.row ? t("parcel.edit") : t("parcel.new")}</SheetTitle>
          <SheetDescription className="font-mono text-xs">
            {(data.cadastre_number as string) || " "}
            {props.note && <span className="ml-2 font-sans text-muted-foreground">· {props.note}</span>}
          </SheetDescription>
        </SheetHeader>
        <form
          id="parcel-form"
          className="flex-1 overflow-y-auto px-6 py-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {props.open && (
            <EntityForm
              key={String(props.row?.id ?? "new")}
              entity={ENTITY}
              uischema={uischema as never}
              data={data}
              showErrors={showErrors}
              onChange={(next) => setData(next)}
            />
          )}
        </form>
        <SheetFooter className="flex-row items-center justify-end gap-2 border-t px-6 py-3">
          {serverErrors && <p className="mr-auto text-sm text-destructive">{serverErrors}</p>}
          <Button type="button" variant="ghost" onClick={props.onClose}>
            {t("action.cancel")}
          </Button>
          <Button type="submit" form="parcel-form" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />}
            {t("action.save")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
