// JSON Forms renderers built from shadcn/ui. Which control is used comes from
// the JSON Schema type and the UI schema's options.widget; data-specific
// widgets (references, photos) read the manifest and the reference index.
import {
  Actions,
  and,
  type ControlProps,
  type JsonFormsRendererRegistryEntry,
  type LayoutProps,
  type RankedTester,
  type UISchemaElement,
  isBooleanControl,
  isCategorization,
  isControl,
  isEnumControl,
  isMultiLineControl,
  isNumberControl,
  isIntegerControl,
  isStringControl,
  optionIs,
  or,
  rankWith,
  uiTypeIs,
} from "@jsonforms/core";
import { JsonFormsDispatch, useJsonForms, withJsonFormsControlProps, withJsonFormsLayoutProps } from "@jsonforms/react";
import { ImagePlus, Plus, Trash2, X } from "lucide-react";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useApp } from "@/app/context";
import { compressImage } from "@/blobs/store";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { tr, type RefRow } from "@/db/refs";
import { openGallery } from "@/features/PhotoGallery";
import { cn } from "@/lib/utils";

const NONE = "__none__";
const CUSTOM = "__custom__";

type Options = Record<string, unknown>;
const opts = (p: { uischema: UISchemaElement }): Options => (p.uischema.options ?? {}) as Options;
const propName = (path: string) => path.split(".").pop() ?? path;

// ---------------------------------------------------------------- field shell

function Field(props: {
  id: string;
  label: string;
  required?: boolean;
  errors?: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", props.className)}>
      {props.label && (
        <Label htmlFor={props.id} className="text-xs font-medium text-muted-foreground">
          {props.label}
          {props.required && <span className="text-destructive"> *</span>}
        </Label>
      )}
      {props.children}
      {props.errors ? (
        <p className="text-xs text-destructive" role="alert">
          {props.errors}
        </p>
      ) : (
        props.hint && <p className="text-xs text-muted-foreground">{props.hint}</p>
      )}
    </div>
  );
}

function shellProps(p: ControlProps) {
  return { id: p.id, label: p.label, required: p.required, errors: p.errors, hint: p.description };
}

// ---------------------------------------------------------------- layouts

function LayoutChildren({ elements, props }: { elements: UISchemaElement[]; props: LayoutProps }) {
  return elements.map((child, i) => (
    <JsonFormsDispatch
      key={i}
      uischema={child}
      schema={props.schema}
      path={props.path}
      enabled={props.enabled}
      renderers={props.renderers}
      cells={props.cells}
    />
  ));
}

const VerticalLayout = withJsonFormsLayoutProps((props) => {
  if (!props.visible) return null;
  const el = props.uischema as UISchemaElement & { elements: UISchemaElement[] };
  return (
    <div className="flex flex-col gap-4">
      <LayoutChildren elements={el.elements} props={props} />
    </div>
  );
});

/** A titled block of controls; the title is the i18n key in `i18n` (or a plain `label`). */
const GroupLayout = withJsonFormsLayoutProps((props) => {
  const ctx = useJsonForms();
  if (!props.visible) return null;
  const el = props.uischema as UISchemaElement & { elements: UISchemaElement[]; i18n?: string; label?: string };
  const title = el.i18n ? (ctx.i18n?.translate?.(el.i18n, el.i18n) ?? el.i18n) : el.label;
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border p-3">
      {title && <legend className="px-1 text-sm font-medium">{title}</legend>}
      <LayoutChildren elements={el.elements} props={props} />
    </fieldset>
  );
});

const HorizontalLayout = withJsonFormsLayoutProps((props) => {
  if (!props.visible) return null;
  const el = props.uischema as UISchemaElement & { elements: UISchemaElement[] };
  const cols = ["", "sm:grid-cols-1", "sm:grid-cols-2", "sm:grid-cols-3", "sm:grid-cols-4"][el.elements.length] ?? "sm:grid-cols-4";
  return (
    <div className={cn("grid grid-cols-1 gap-4", cols)}>
      <LayoutChildren elements={el.elements} props={props} />
    </div>
  );
});

/** Scopes of every control below an element, as property names. */
function controlNames(el: UISchemaElement): string[] {
  const e = el as UISchemaElement & { scope?: string; elements?: UISchemaElement[] };
  const own = e.scope ? [e.scope.split("/").pop()!] : [];
  return own.concat((e.elements ?? []).flatMap(controlNames));
}

const Categorization = withJsonFormsLayoutProps((props) => {
  const ctx = useJsonForms();
  const translate = ctx.i18n?.translate;
  const el = props.uischema as UISchemaElement & { elements: (UISchemaElement & { i18n?: string; label?: string; elements: UISchemaElement[] })[] };
  const showErrors = ctx.core?.validationMode === "ValidateAndShow";
  const errorFields = new Set(
    (ctx.core?.errors ?? []).map((e) =>
      e.keyword === "required" ? String(e.params.missingProperty) : e.instancePath.split("/")[1] ?? "",
    ),
  );
  if (!props.visible) return null;
  return (
    <Tabs defaultValue="0" className="gap-4">
      <TabsList className="h-auto w-full flex-wrap justify-start">
        {el.elements.map((cat, i) => {
          const label = translate?.(`${cat.i18n ?? cat.label}.label`, cat.label ?? cat.i18n ?? `#${i + 1}`) ?? cat.label;
          const hasError = showErrors && controlNames(cat).some((n) => errorFields.has(n));
          return (
            <TabsTrigger key={i} value={String(i)} className="relative grow-0">
              {label}
              {hasError && <span className="ml-1.5 inline-block size-2 rounded-full bg-destructive" aria-label="!" />}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {el.elements.map((cat, i) => (
        // Keep every tab mounted so validation and linked fields see all values.
        <TabsContent key={i} value={String(i)} forceMount className="data-[state=inactive]:hidden">
          <div className="flex flex-col gap-4">
            <LayoutChildren elements={cat.elements} props={props} />
          </div>
        </TabsContent>
      ))}
    </Tabs>
  );
});

// ---------------------------------------------------------------- simple controls

const TextControl = withJsonFormsControlProps((p) => {
  if (!p.visible) return null;
  const o = opts(p);
  return (
    <Field {...shellProps(p)}>
      <Input
        id={p.id}
        type={o.widget === "phone" ? "tel" : p.schema.format === "uri" ? "url" : "text"}
        inputMode={o.widget === "phone" ? "tel" : undefined}
        value={(p.data as string) ?? ""}
        disabled={!p.enabled}
        aria-invalid={Boolean(p.errors)}
        onChange={(e) => p.handleChange(p.path, e.target.value === "" ? null : e.target.value)}
      />
    </Field>
  );
});

/**
 * A list of short strings, one input each (phones: widget "phones"). Empty
 * inputs are kept on screen while typing but never saved.
 */
const StringListControl = withJsonFormsControlProps((p) => {
  const { t } = useTranslation();
  const saved = useMemo(() => (Array.isArray(p.data) ? (p.data as string[]) : []), [p.data]);
  const [items, setItems] = useState<string[]>(() => (saved.length ? saved : [""]));
  // Follow values set from outside (another record opened, form reset).
  useEffect(() => {
    setItems((cur) => (cur.filter(Boolean).join("\n") === saved.join("\n") ? cur : saved.length ? saved : [""]));
  }, [saved]);
  if (!p.visible) return null;
  const o = opts(p);
  const phones = o.widget === "phones";
  const items_ = p.schema.items as { pattern?: string } | undefined;
  const pattern = items_?.pattern ? new RegExp(items_.pattern) : null;
  const max = typeof p.schema.maxItems === "number" ? p.schema.maxItems : 20;
  const commit = (next: string[]) => {
    setItems(next);
    const clean = next.map((v) => v.trim()).filter(Boolean);
    p.handleChange(p.path, clean);
  };
  return (
    <Field {...shellProps(p)}>
      <div className="space-y-2" data-list={propName(p.path)}>
        {items.map((v, i) => (
          <div key={i} className="flex gap-2">
            <Input
              id={i === 0 ? p.id : `${p.id}-${i}`}
              type={phones ? "tel" : "text"}
              inputMode={phones ? "tel" : undefined}
              autoComplete={phones ? "tel" : undefined}
              value={v}
              disabled={!p.enabled}
              aria-label={i === 0 ? undefined : `${p.label} ${i + 1}`}
              aria-invalid={Boolean(v.trim() && pattern && !pattern.test(v.trim()))}
              onChange={(e) => commit(items.map((x, j) => (j === i ? e.target.value : x)))}
            />
            {items.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={t("action.remove")}
                onClick={() => commit(items.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            )}
          </div>
        ))}
        {items.length < max && (
          <Button type="button" variant="outline" size="sm" disabled={!p.enabled || !items[items.length - 1]?.trim()} onClick={() => setItems([...items, ""])}>
            <Plus /> {t(phones ? "action.add_phone" : "action.add_item")}
          </Button>
        )}
      </div>
    </Field>
  );
});

const MultiLineControl = withJsonFormsControlProps((p) => {
  if (!p.visible) return null;
  return (
    <Field {...shellProps(p)}>
      <Textarea
        id={p.id}
        rows={4}
        value={(p.data as string) ?? ""}
        disabled={!p.enabled}
        aria-invalid={Boolean(p.errors)}
        onChange={(e) => p.handleChange(p.path, e.target.value === "" ? null : e.target.value)}
      />
    </Field>
  );
});

/** Applies a digit mask such as "0000000000:00:000:0000". */
export function applyMask(raw: string, mask: string): string {
  const digits = raw.replace(/\D/g, "");
  let out = "";
  let d = 0;
  for (const m of mask) {
    if (d >= digits.length) break;
    if (m === "0") out += digits[d++];
    else out += m;
  }
  return out;
}

const MaskedControl = withJsonFormsControlProps((p) => {
  if (!p.visible) return null;
  const mask = String(opts(p).mask ?? "");
  return (
    <Field {...shellProps(p)}>
      <Input
        id={p.id}
        className="font-mono tracking-tight"
        inputMode="numeric"
        placeholder={String(opts(p).example ?? "")}
        value={(p.data as string) ?? ""}
        disabled={!p.enabled}
        aria-invalid={Boolean(p.errors)}
        onChange={(e) => {
          const v = applyMask(e.target.value, mask);
          p.handleChange(p.path, v === "" ? undefined : v);
        }}
      />
    </Field>
  );
});

/** Decimal input that accepts "1 234,5" and keeps the text while typing. */
const NumberControl = withJsonFormsControlProps((p) => {
  const { t } = useTranslation();
  const ctx = useJsonForms();
  const o = opts(p);
  const value = p.data as number | null | undefined;
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => {
    const parsed = parseDecimal(text);
    if (parsed !== value && !(parsed === null && value == null)) setText(value == null ? "" : String(value));
  }, [value]);
  if (!p.visible) return null;
  const formData = (ctx.core?.data ?? {}) as Record<string, unknown>;
  const suffix =
    o.widget === "money" ? String(formData.currency ?? "") : o.unitI18n ? t(String(o.unitI18n)) : "";
  const linked = Boolean((o.linked as unknown) ?? null);
  return (
    <Field {...shellProps(p)} hint={p.description || (linked ? t("hint.price_linked") : undefined)}>
      <div className="relative">
        <Input
          id={p.id}
          inputMode="decimal"
          className={cn("text-right tabular-nums", suffix && "pr-12")}
          value={text}
          disabled={!p.enabled}
          aria-invalid={Boolean(p.errors)}
          onChange={(e) => {
            setText(e.target.value);
            const parsed = parseDecimal(e.target.value);
            p.handleChange(p.path, Number.isNaN(parsed) ? e.target.value : (parsed ?? undefined));
          }}
        />
        {suffix && (
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
            {suffix}
          </span>
        )}
      </div>
    </Field>
  );
});

export function parseDecimal(text: string): number | null {
  const cleaned = text.replace(/[\s ]/g, "").replace(",", ".");
  if (cleaned === "") return null;
  return /^-?\d*\.?\d+$|^-?\d+\.$/.test(cleaned) ? Number(cleaned) : NaN;
}

const BooleanControl = withJsonFormsControlProps((p) => {
  if (!p.visible) return null;
  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={p.id}
        className="flex w-fit cursor-pointer items-center gap-2.5 rounded-md border bg-card px-3 py-2 text-sm hover:bg-accent/50"
      >
        <Checkbox
          id={p.id}
          checked={Boolean(p.data)}
          disabled={!p.enabled}
          onCheckedChange={(v) => p.handleChange(p.path, v === true)}
        />
        {p.label}
      </label>
      {p.description && !p.data && <p className="text-xs text-muted-foreground">{p.description}</p>}
    </div>
  );
});

// ---------------------------------------------------------------- selects

interface Option {
  value: string;
  label: string;
}

function SimpleSelect(props: {
  id: string;
  value: string | null | undefined;
  options: Option[];
  groups?: { label: string; options: Option[] }[];
  onChange: (v: string | null) => void;
  clearable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  extra?: Option;
}) {
  const { t } = useTranslation();
  return (
    <Select
      value={props.value ?? ""}
      onValueChange={(v) => props.onChange(v === NONE ? null : v)}
      disabled={props.disabled}
    >
      <SelectTrigger id={props.id} className="w-full min-w-0" aria-invalid={props.invalid}>
        <SelectValue placeholder={props.placeholder ?? t("select.placeholder")} />
      </SelectTrigger>
      <SelectContent className="max-h-80">
        {props.clearable && <SelectItem value={NONE}>{t("select.none")}</SelectItem>}
        {props.options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
        {props.groups?.map((g) => (
          <SelectGroup key={g.label}>
            <SelectLabel className="text-xs font-semibold text-foreground/80">{g.label}</SelectLabel>
            {g.options.map((o) => (
              <SelectItem key={o.value} value={o.value} className="pl-4">
                {o.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
        {props.extra && (
          <SelectItem value={props.extra.value} className="text-primary">
            {props.extra.label}
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}

const EnumControl = withJsonFormsControlProps((p) => {
  const { t } = useTranslation();
  if (!p.visible) return null;
  const entity = String(p.config?.entity ?? "");
  const field = propName(p.path);
  const values = ((p.schema.enum ?? []) as (string | null)[]).filter((v): v is string => v !== null);
  return (
    <Field {...shellProps(p)}>
      <SimpleSelect
        id={p.id}
        value={p.data as string}
        disabled={!p.enabled}
        invalid={Boolean(p.errors)}
        clearable={!p.required}
        options={values.map((v) => ({ value: v, label: t(`enum.${entity}.${field}.${v}`, { defaultValue: v }) }))}
        onChange={(v) => p.handleChange(p.path, v ?? undefined)}
      />
    </Field>
  );
});

const liveRows = (rows: RefRow[] | undefined) => (rows ?? []).filter((r) => !r.deleted_at);

const RefSelectControl = withJsonFormsControlProps((p) => {
  const { refs } = useApp();
  const { i18n } = useTranslation();
  if (!p.visible) return null;
  const entity = String(opts(p).ref);
  const rows = liveRows(refs.get(entity)?.rows);
  return (
    <Field {...shellProps(p)}>
      <SimpleSelect
        id={p.id}
        value={p.data as string}
        disabled={!p.enabled}
        invalid={Boolean(p.errors)}
        clearable={!p.required}
        options={rows.map((r) => ({ value: String(r.id), label: tr(r.name, i18n.language) }))}
        onChange={(v) => p.handleChange(p.path, v ?? (p.required ? undefined : null))}
      />
    </Field>
  );
});

/** Two-level classifier (sections → types), optionally filtered by another field. */
const RefTreeSelectControl = withJsonFormsControlProps((p) => {
  const { refs } = useApp();
  const { i18n } = useTranslation();
  const ctx = useJsonForms();
  if (!p.visible) return null;
  const o = opts(p);
  const table = refs.get(String(o.ref));
  const selectable = new Set((o.selectable as string[] | undefined) ?? []);
  const formData = (ctx.core?.data ?? {}) as Record<string, unknown>;
  const filter = Object.entries((o.filterBy as Record<string, string> | undefined) ?? {});
  const lang = i18n.language;

  const groups = liveRows(table?.children.get(null))
    .filter((section) =>
      filter.every(([refField, scope]) => {
        const wanted = formData[scope.split("/").pop()!];
        const own = section[refField];
        return !wanted || own === null || own === undefined || own === wanted;
      }),
    )
    .map((section) => ({
      label: `${section.id}. ${tr(section.name, lang)}`,
      options: liveRows(table?.children.get(section.id))
        .filter((r) => !selectable.size || selectable.has(String(r.level)))
        .map((r) => ({ value: String(r.id), label: `${r.id} — ${tr(r.name, lang)}` })),
    }))
    .filter((g) => g.options.length);

  return (
    <Field {...shellProps(p)}>
      <SimpleSelect
        id={p.id}
        value={p.data as string}
        disabled={!p.enabled}
        invalid={Boolean(p.errors)}
        clearable={!p.required}
        options={[]}
        groups={groups}
        onChange={(v) => p.handleChange(p.path, v ?? (p.required ? undefined : null))}
      />
    </Field>
  );
});

/**
 * Chained selects over a tree reference (raion → hromada → settlement). The
 * stored value is the deepest unit chosen; "other" keeps the middle level and
 * writes free text to the property named in allowCustom.
 */
const RefCascadeControl = withJsonFormsControlProps((p) => {
  const { refs } = useApp();
  const { t, i18n } = useTranslation();
  const ctx = useJsonForms();
  const o = opts(p);
  const entity = String(o.ref);
  const levels = (o.levels as string[][]) ?? [];
  const custom = o.allowCustom as { property: string } | undefined;
  const table = refs.get(entity);
  const formData = (ctx.core?.data ?? {}) as Record<string, unknown>;
  const customText = custom ? ((formData[custom.property] as string | null) ?? null) : null;
  const lang = i18n.language;
  const baseId = useId();

  // Chain of selected ids, top level first, derived from the stored value.
  const chain = useMemo(() => {
    const out: (string | null)[] = levels.map(() => null);
    let row = p.data ? table?.byId.get(String(p.data)) : undefined;
    while (row) {
      const lvl = levels.findIndex((l) => l.includes(String(row!.level)));
      if (lvl >= 0) out[lvl] = String(row.id);
      row = row.parent_id ? table?.byId.get(row.parent_id) : undefined;
    }
    return out;
  }, [p.data, table, levels]);
  const [customMode, setCustomMode] = useState(Boolean(customText));
  if (!p.visible) return null;

  const optionsAt = (i: number): Option[] => {
    const allowed = new Set(levels[i]);
    let rows: RefRow[];
    if (i === 0) rows = liveRows(table?.rows).filter((r) => allowed.has(String(r.level)));
    else rows = chain[i - 1] ? liveRows(table?.children.get(chain[i - 1]!)).filter((r) => allowed.has(String(r.level))) : [];
    return rows.map((r) => ({ value: String(r.id), label: tr(r.name, lang) }));
  };

  const setCustomText = (text: string | null) =>
    custom && ctx.dispatch?.(Actions.update(custom.property, () => text));

  const pick = (i: number, id: string | null) => {
    if (i === levels.length - 1 && custom && id === CUSTOM) {
      // Free-text settlement: the stored unit stays at the level above.
      setCustomMode(true);
      p.handleChange(p.path, chain[i - 1] ?? undefined);
      return;
    }
    setCustomMode(false);
    if (customText) setCustomText(null);
    // Choosing a higher level clears the levels below it.
    p.handleChange(p.path, id ?? (i > 0 ? (chain[i - 1] ?? undefined) : undefined));
  };

  const labels = [t(`field.${p.config?.entity}.${propName(p.path)}.top`), t(`field.${p.config?.entity}.${propName(p.path)}.middle`), p.label];
  const lastIndex = levels.length - 1;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {levels.map((_, i) => {
          const options = optionsAt(i);
          const isLast = i === lastIndex;
          const value = isLast && customMode ? CUSTOM : chain[i];
          return (
            <Field key={i} id={`${baseId}-${i}`} label={labels[i] ?? ""} required={p.required}>
              <SimpleSelect
                id={`${baseId}-${i}`}
                value={value}
                options={options}
                disabled={!p.enabled || (i > 0 && !chain[i - 1])}
                placeholder={i > 0 && !chain[i - 1] ? t("select.parent_first") : undefined}
                invalid={Boolean(p.errors) && !value}
                extra={isLast && custom && chain[i - 1] ? { value: CUSTOM, label: t(`field.${p.config?.entity}.${propName(p.path)}.custom`) } : undefined}
                onChange={(v) => pick(i, v)}
              />
            </Field>
          );
        })}
      </div>
      {custom && customMode && (
        <Input
          autoFocus
          aria-label={t(`field.${p.config?.entity}.${custom.property}`)}
          placeholder={t(`field.${p.config?.entity}.${custom.property}`)}
          value={customText ?? ""}
          onChange={(e) => setCustomText(e.target.value || null)}
        />
      )}
      {p.errors && (
        <p className="text-xs text-destructive" role="alert">
          {p.errors}
        </p>
      )}
    </div>
  );
});

// ---------------------------------------------------------------- photos

interface Photo {
  sha256: string;
  mime: string;
  caption?: string | null;
}

export function Thumb({ sha256, alt }: { sha256: string; alt: string }) {
  const { blobs, revision } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  // Until the picture is found, look again when synced data or photos arrive.
  const retry = url ? 0 : revision;
  useEffect(() => {
    let objectUrl: string | null = null;
    let live = true;
    void blobs.preview(sha256).then((b) => {
      if (b && live) setUrl((objectUrl = URL.createObjectURL(b)));
    });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [blobs, sha256, retry]);
  return url ? (
    <img src={url} alt={alt} className="aspect-[4/3] w-full rounded-md object-cover" />
  ) : (
    <div className="aspect-[4/3] w-full animate-pulse rounded-md bg-muted" />
  );
}

const BlobGalleryControl = withJsonFormsControlProps((p) => {
  const { blobs } = useApp();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (!p.visible) return null;
  const photos = ((p.data as Photo[] | undefined) ?? []).slice();

  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      const added: Photo[] = [];
      for (const file of Array.from(files)) {
        const ref = await blobs.add(await compressImage(file));
        if (!photos.some((ph) => ph.sha256 === ref.sha256)) added.push({ sha256: ref.sha256, mime: ref.mime, caption: null });
      }
      p.handleChange(p.path, [...photos, ...added]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Field {...shellProps(p)}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photos.map((ph, i) => (
          <figure key={ph.sha256} className="group relative flex flex-col gap-1.5 rounded-lg border bg-card p-1.5">
            <button type="button" className="cursor-zoom-in rounded-md" onClick={() => openGallery(photos, i)} aria-label={t("photos.view")}>
              <Thumb sha256={ph.sha256} alt={ph.caption ?? ""} />
            </button>
            <Input
              className="h-8 text-xs"
              placeholder={t("photos.caption")}
              value={ph.caption ?? ""}
              onChange={(e) => {
                const next = photos.slice();
                next[i] = { ...ph, caption: e.target.value || null };
                p.handleChange(p.path, next);
              }}
            />
            <Button
              type="button"
              size="icon"
              variant="secondary"
              className="absolute top-2.5 right-2.5 size-7 opacity-90 shadow-sm"
              aria-label={t("photos.remove")}
              onClick={() => p.handleChange(p.path, photos.filter((_, j) => j !== i))}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </figure>
        ))}
        <label
          className={cn(
            "flex aspect-[4/3] cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed text-center text-xs text-muted-foreground transition hover:border-primary hover:text-primary",
            busy && "pointer-events-none opacity-60",
          )}
        >
          <ImagePlus className="size-6" />
          {t("photos.add")}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="sr-only"
            onChange={(e) => {
              void add(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {!photos.length && <p className="text-xs text-muted-foreground">{t("photos.empty")}</p>}
    </Field>
  );
});

// ---------------------------------------------------------------- registry

const widget = (name: string) => and(isControl, optionIs("widget", name));

export const renderers: JsonFormsRendererRegistryEntry[] = [
  { tester: rankWith(1, uiTypeIs("VerticalLayout")), renderer: VerticalLayout },
  { tester: rankWith(1, uiTypeIs("Group")), renderer: GroupLayout },
  { tester: rankWith(1, uiTypeIs("HorizontalLayout")), renderer: HorizontalLayout },
  { tester: rankWith(2, isCategorization), renderer: Categorization },
  { tester: rankWith(1, isControl), renderer: TextControl },
  { tester: rankWith(2, isStringControl), renderer: TextControl },
  { tester: rankWith(3, isMultiLineControl), renderer: MultiLineControl },
  { tester: rankWith(2, or(isNumberControl, isIntegerControl)), renderer: NumberControl },
  { tester: rankWith(2, isBooleanControl), renderer: BooleanControl },
  { tester: rankWith(3, isEnumControl), renderer: EnumControl },
  { tester: rankWith(10, widget("masked")), renderer: MaskedControl },
  { tester: rankWith(10, widget("decimal")), renderer: NumberControl },
  { tester: rankWith(10, widget("money")), renderer: NumberControl },
  { tester: rankWith(10, widget("phone")), renderer: TextControl },
  { tester: rankWith(10, widget("phones")), renderer: StringListControl },
  { tester: rankWith(10, widget("ref-select")), renderer: RefSelectControl },
  { tester: rankWith(10, widget("ref-tree-select")), renderer: RefTreeSelectControl },
  { tester: rankWith(10, widget("ref-cascade")), renderer: RefCascadeControl },
  { tester: rankWith(10, widget("blob-gallery")), renderer: BlobGalleryControl },
] satisfies { tester: RankedTester; renderer: unknown }[];
