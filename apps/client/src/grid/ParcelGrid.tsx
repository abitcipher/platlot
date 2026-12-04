// SVAR DataGrid driven by the grid schema (columns, groups, formatting,
// totals, row actions) and by the user's saved layout (order, width, hidden,
// collapsed groups, sort, frozen columns, density). Every change the user
// makes in the grid is reported back through onLayout and saved.
import {
  ContextMenu,
  Grid,
  HeaderMenu,
  Willow,
  WillowDark,
  type IApi,
  type ICellProps,
  type IColumnConfig,
} from "@svar-ui/react-grid";
import { Copy, ExternalLink, FileText, GripVertical, Pencil, Trash2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatMoney, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { dragPayload, writeDrag } from "./dnd";
import { buildHeaders, type HeaderSpec } from "./headers";
import { columnLabel, type DisplayRow, type GridColumnSpec, type GridSpec, detailsKey } from "./model";
import { pageCount, Pager } from "./Pager";
import { nextSort, ROW_HEIGHT, setColumn, type GridLayout } from "./settings";
import { openGallery, type GalleryPhoto } from "@/features/PhotoGallery";

export type RowMenuAction = "edit" | "delete" | "filter-only" | "filter-exclude" | "filter-advanced" | "collect" | "copy" | "offer";

export interface ParcelGridProps {
  grid: GridSpec;
  rows: DisplayRow[];
  layout: GridLayout;
  onLayout: (update: (l: GridLayout) => GridLayout) => void;
  dark: boolean;
  onEdit: (row: DisplayRow) => void;
  onDelete: (row: DisplayRow) => void;
  /** Row action "offer": a commercial offer (PDF) for this parcel. */
  onOffer?: (row: DisplayRow) => void;
  /** Right-click menu on a cell; column is the clicked data column, if any. */
  onMenu: (action: RowMenuAction, row: DisplayRow, column: GridColumnSpec | null, selected: DisplayRow[]) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  /** The rows the user selected in the table (checkbox column or click / Ctrl / Shift). */
  onSelectionChange?: (rows: DisplayRow[]) => void;
  /** Changes when the filters or sort change: paging goes back to the first page. */
  pageKey?: string;
}

const ACTIONS = "_actions";

function sumByCurrency(rows: DisplayRow[], column: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const v = r[column];
    if (typeof v !== "number") continue;
    const cur = String(r._row.currency ?? "USD");
    out.set(cur, (out.get(cur) ?? 0) + v);
  }
  return out;
}

function footerText(col: GridColumnSpec, rows: DisplayRow[], lang: string): string {
  if (!col.total) return "";
  const nums = rows.map((r) => r[col.id]).filter((v): v is number => typeof v === "number");
  if (col.as === "money" && col.total === "sum") {
    return [...sumByCurrency(rows, col.id)].map(([cur, sum]) => formatMoney(sum, cur, lang)).join(" + ");
  }
  const sum = nums.reduce((a, b) => a + b, 0);
  if (col.total === "sum") return formatNumber(sum, lang, 4);
  return nums.length ? `Ø ${formatNumber(sum / nums.length, lang)}` : "";
}

/** Puts the footer text on the last header row's level (footer has one row). */
function withFooter(header: HeaderSpec, footer: string, twoRows: boolean): Pick<IColumnConfig, "header" | "footer"> {
  return { header: header as IColumnConfig["header"], footer: twoRows ? [{ text: footer }] : footer } as Pick<IColumnConfig, "header" | "footer">;
}

export function ParcelGrid(props: ParcelGridProps) {
  const { grid, rows, layout, dark } = props;
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useRef<IApi | null>(null);
  // The menus need the api as a prop, which exists only after the grid's init.
  const [menuApi, setMenuApi] = useState<IApi | undefined>(undefined);

  // Handlers registered once in init() read the latest props through this ref.
  const latest = useRef(props);
  latest.current = props;

  // Paging: the grid gets one page of rows; totals still count all of them.
  const [paging, setPaging] = useState({ page: 1, key: props.pageKey });
  if (paging.key !== props.pageKey) setPaging({ page: 1, key: props.pageKey });
  const pages = pageCount(rows.length, layout.pageSize);
  const page = Math.min(paging.key === props.pageKey ? paging.page : 1, pages);
  const pageRows = useMemo(
    () => (layout.pageSize ? rows.slice((page - 1) * layout.pageSize, page * layout.pageSize) : rows),
    [rows, page, layout.pageSize],
  );

  const selectedRows = useCallback((): DisplayRow[] => {
    const ids = api.current?.getState().selectedRows ?? [];
    const set = new Set(ids.map(String));
    return latest.current.rows.filter((r) => set.has(r.id));
  }, []);

  const groupOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of grid.groups ?? []) for (const c of g.columns) m.set(c, g.id);
    return m;
  }, [grid]);

  const columns = useMemo<IColumnConfig[]>(() => {
    const specs = new Map(grid.columns.map((c) => [c.id, c]));
    const twoRows = Boolean(grid.groups?.length);
    const headers = buildHeaders(
      grid,
      layout,
      (id) => columnLabel(t, grid, specs.get(id)!),
      (gid) => t((grid.groups ?? []).find((g) => g.id === gid)?.i18n ?? gid),
    );
    const cols: IColumnConfig[] = layout.columns
      .filter((c) => specs.has(c.id))
      .map((state) => {
        const col = specs.get(state.id)!;
        const config: IColumnConfig = {
          id: col.id,
          ...withFooter(headers.get(col.id) ?? columnLabel(t, grid, col), footerText(col, rows, lang), twoRows),
          width: state.width ?? col.width,
          hidden: Boolean(state.hidden),
          sort: col.sort ?? false,
          resize: true,
          css: cn(col.align === "right" && "text-right tabular-nums", col.mono && "font-mono text-xs"),
        };
        const cell = cellFor(col, lang, t);
        if (cell) config.cell = cell;
        return config;
      });

    const actions = new Set(grid.rowActions ?? []);
    if (actions.size || grid.drag?.out) {
      cols.unshift({
        id: ACTIONS,
        header: twoRows ? [{ text: "", rowspan: 2 }] : "",
        footer: twoRows ? [{ text: "" }] : "",
        width: (grid.drag?.out ? 24 : 0) + actions.size * 30 + 14,
        cell: ({ row }: ICellProps) => (
          <div className="flex h-full items-center gap-0.5">
            {grid.drag?.out && (
              <span
                draggable
                role="button"
                tabIndex={-1}
                aria-label={t("dnd.handle")}
                title={t("dnd.handle")}
                className="cursor-grab rounded p-0.5 text-muted-foreground hover:bg-accent active:cursor-grabbing"
                onMouseDown={(e) => e.stopPropagation()}
                onDragStart={(e) => {
                  const me = row as DisplayRow;
                  const selected = selectedRows();
                  const dragged = selected.some((r) => r.id === me.id) ? selected : [me];
                  writeDrag(e.dataTransfer, dragPayload(grid, dragged, (id) => columnLabel(t, grid, specs.get(id)!)));
                  const ghost = document.createElement("div");
                  ghost.className = "dnd-ghost";
                  ghost.textContent = dragged.length > 1 ? t("dnd.rows", { count: dragged.length }) : String(me.cadastre_number ?? "");
                  document.body.appendChild(ghost);
                  e.dataTransfer.setDragImage(ghost, 12, 12);
                  setTimeout(() => ghost.remove());
                  latest.current.onDragStart?.();
                  // The grid may re-render this cell mid-drag, so React's dragend on it
                  // can be lost; listen on the window instead.
                  const end = () => {
                    window.removeEventListener("dragend", end, true);
                    window.removeEventListener("drop", end, true);
                    latest.current.onDragEnd?.();
                  };
                  window.addEventListener("dragend", end, true);
                  window.addEventListener("drop", end, true);
                }}
              >
                <GripVertical className="size-4" />
              </span>
            )}
            {actions.has("edit") && (
              <Button size="icon" variant="ghost" className="size-7" title={t("action.edit")} aria-label={t("action.edit")} onClick={() => latest.current.onEdit(row as DisplayRow)}>
                <Pencil className="size-3.5" />
              </Button>
            )}
            {actions.has("offer") && (
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                title={t("offer.row_action")}
                aria-label={t("offer.row_action")}
                onClick={() => latest.current.onOffer?.(row as DisplayRow)}
              >
                <FileText className="size-3.5" />
              </Button>
            )}
            {actions.has("delete") && (
              <Button
                size="icon"
                variant="ghost"
                className="size-7 text-destructive hover:text-destructive"
                title={t("action.delete")}
                aria-label={t("action.delete")}
                onClick={() => latest.current.onDelete(row as DisplayRow)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            )}
          </div>
        ),
      });
    }
    return cols;
  }, [grid, layout, rows, lang, t, selectedRows]);

  const init = useCallback(
    (a: IApi) => {
      api.current = a;
      setTimeout(() => setMenuApi(a));
      const update = (fn: (l: GridLayout) => GridLayout) => latest.current.onLayout(fn);
      // Sorting is ours (saved, and applied before rows reach the grid).
      a.intercept("sort-rows", (ev) => {
        if (ev.key) update((l) => ({ ...l, sort: nextSort(l.sort, String(ev.key), Boolean(ev.add)) }));
        return false;
      });
      // Selection changes arrive before the state updates; read it afterwards.
      a.on("select-row", () => setTimeout(() => latest.current.onSelectionChange?.(selectedRows())));
      a.on("hide-column", (ev) => {
        const id = String(ev.id);
        if (id === ACTIONS) return;
        update((l) => setColumn(l, id, { hidden: ev.mode ?? !l.columns.find((c) => c.id === id)?.hidden }));
      });
      a.on("resize-column", (ev) => {
        if (ev.inProgress || !ev.width) return;
        const id = String(ev.id);
        if (id !== ACTIONS) update((l) => setColumn(l, id, { width: Math.round(ev.width!) }));
      });
      a.on("collapse-column", (ev) => {
        const group = groupOf.get(String(ev.id));
        if (!group) return;
        update((l) => {
          const now = l.collapsed.includes(group);
          const collapse = ev.mode ?? !now;
          return { ...l, collapsed: collapse ? [...new Set([...l.collapsed, group])] : l.collapsed.filter((g) => g !== group) };
        });
      });
    },
    [groupOf, selectedRows],
  );

  // Right-click: remember the clicked column (the grid menu only reports the row).
  const clickedColumn = useRef<string | null>(null);
  const menuOptions = useMemo(
    () => [
      { id: "edit", text: t("action.edit"), icon: "wxi-edit" },
      { id: "filter-only", text: t("menu.filter_only"), icon: "wxi-filter" },
      { id: "filter-exclude", text: t("menu.filter_exclude"), icon: "wxi-close" },
      { id: "filter-advanced", text: t("menu.filter_advanced"), icon: "wxi-filter" },
      { comp: "separator" },
      { id: "collect", text: t("menu.collect"), icon: "wxi-plus" },
      { id: "copy", text: t("menu.copy_rows"), icon: "wxi-content-copy" },
      { id: "offer", text: t("menu.offer"), icon: "wxi-file" },
      { comp: "separator" },
      { id: "delete", text: t("action.delete"), icon: "wxi-delete" },
    ],
    [t],
  );

  const Theme = dark ? WillowDark : Willow;
  const sortMarks = useMemo(
    () => Object.fromEntries(layout.sort.map((s, index) => [s.key, { order: s.order, ...(layout.sort.length > 1 ? { index } : {}) }])),
    [layout.sort],
  );
  const menuColumns = useMemo(() => Object.fromEntries(grid.columns.map((c) => [c.id, true])), [grid]);
  const twoRows = Boolean(grid.groups?.length);

  return (
    <Theme fonts={false}>
      <div
        className={cn("flex h-full flex-col", layout.wrap && "grid-wrap")}
        onContextMenuCapture={(e) => {
          const cell = (e.target as HTMLElement).closest("[data-col-id]");
          // SVAR writes ids into the DOM as ":<id>".
          clickedColumn.current = cell?.getAttribute("data-col-id")?.replace(/^:/, "") ?? null;
        }}
      >
        <div className="min-h-0 flex-1">
        <ContextMenu
          api={menuApi}
          options={menuOptions}
          filter={(option) => {
            const col = clickedColumn.current;
            const isData = Boolean(col && col !== ACTIONS);
            return !String(option.id ?? "").startsWith("filter-") || isData;
          }}
          onClick={(ev) => {
            const action = ev.option?.id as RowMenuAction | undefined;
            const rowId = String(ev.context ?? "").replace(/^:/, "");
            const row = latest.current.rows.find((r) => r.id === rowId);
            if (!action || !row) return;
            const col = grid.columns.find((c) => c.id === clickedColumn.current) ?? null;
            const selected = selectedRows();
            latest.current.onMenu(action, row, col, selected.some((r) => r.id === row.id) ? selected : [row]);
          }}
        >
          <HeaderMenu api={menuApi} columns={menuColumns}>
            <Grid
              init={init}
              data={pageRows}
              columns={columns}
              footer={layout.footer}
              autoRowHeight={layout.wrap}
              multiselect
              select
              sortMarks={sortMarks}
              split={{ left: Math.min(layout.frozen, layout.columns.filter((c) => !c.hidden).length) + 1 }}
              sizes={{
                rowHeight: ROW_HEIGHT[layout.density],
                headerHeight: twoRows ? 34 : 40,
                footerHeight: 38,
              }}
            />
          </HeaderMenu>
        </ContextMenu>
        </div>
        {layout.pageSize > 0 && (
          <Pager
            page={page}
            pageSize={layout.pageSize}
            total={rows.length}
            onPage={(p) => setPaging({ page: p, key: props.pageKey })}
            onPageSize={(size) => props.onLayout((l) => ({ ...l, pageSize: size }))}
          />
        )}
      </div>
    </Theme>
  );
}

function cellFor(col: GridColumnSpec, lang: string, t: ReturnType<typeof useTranslation>["t"]) {
  if (col.as === "money") {
    return ({ row }: ICellProps) => (
      <span className="block text-right font-medium tabular-nums">{formatMoney(row[col.id], String(row._row.currency ?? "USD"), lang)}</span>
    );
  }
  if (col.id === "area_ha") {
    return ({ row }: ICellProps) => <span className="block text-right font-semibold tabular-nums">{formatNumber(row[col.id], lang, 4)}</span>;
  }
  if (col.as === "badge") {
    return ({ row }: ICellProps) => {
      const v = row[col.id];
      if (v === null || v === "" || v === undefined) return null;
      const yes = row._row[col.id] === true;
      const lines = (row[detailsKey(col)] as string[] | undefined) ?? [];
      const badge = (
        <Badge variant={yes ? "default" : "secondary"} className={cn("truncate font-normal", lines.length ? "shrink-0" : "max-w-full")}>
          {String(v)}
        </Badge>
      );
      if (!lines.length) return badge;
      return (
        <span className="flex min-w-0 items-center gap-1.5" title={lines.join("\n")} data-note>
          {badge}
          <span className="flex min-w-0 flex-col text-xs leading-tight">
            {lines.map((l, i) => (
              <span key={i} className={cn("truncate", i > 0 && "text-muted-foreground")}>
                {l}
              </span>
            ))}
          </span>
        </span>
      );
    };
  }
  if (col.as === "link") {
    return ({ row }: ICellProps) => {
      const url = row._row[col.id];
      return typeof url === "string" && url ? (
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
          {t("action.open_map")} <ExternalLink className="size-3" />
        </a>
      ) : null;
    };
  }
  if (col.as === "phone") {
    return ({ row }: ICellProps) => {
      const raw = row._row[col.id];
      const phones = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === "string" && v !== "");
      if (!phones.length) return null;
      return (
        <span className="block truncate tabular-nums" title={phones.join("\n")}>
          {phones.map((v, i) => (
            <span key={v}>
              {i > 0 && ", "}
              <a href={`tel:${v.replace(/[^\d+]/g, "")}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                {v}
              </a>
            </span>
          ))}
        </span>
      );
    };
  }
  if (col.as === "blob-count") {
    return ({ row }: ICellProps) => {
      if (!row[col.id]) return null;
      const photos = row._row[col.id] as GalleryPhoto[];
      return (
        <button
          type="button"
          className="cursor-zoom-in"
          title={t("photos.view")}
          onClick={(e) => {
            e.stopPropagation();
            openGallery(photos);
          }}
        >
          <Badge variant="outline" className="hover:bg-accent">
            📷 {String(row[col.id])}
          </Badge>
        </button>
      );
    };
  }
  if (col.copy) {
    return ({ row }: ICellProps) => (
      <span className="group flex items-center gap-1">
        <span className="truncate font-mono text-xs">{String(row[col.id] ?? "")}</span>
        <button
          type="button"
          className="opacity-0 transition group-hover:opacity-100"
          aria-label={t("action.copy")}
          onClick={(e) => {
            e.stopPropagation();
            void navigator.clipboard.writeText(String(row[col.id] ?? ""));
            toast(t("action.copied"));
          }}
        >
          <Copy className="size-3.5 text-muted-foreground" />
        </button>
      </span>
    );
  }
  return null;
}
