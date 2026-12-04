// The table's page bar: "1–50 з 120", page buttons and rows per page (the
// same setting as in the table settings panel).
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PAGE_SIZES, type PageSize } from "./settings";

/** Number of pages for `total` rows; at least 1. */
export const pageCount = (total: number, size: number) => (size ? Math.max(1, Math.ceil(total / size)) : 1);

export function Pager({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
}: {
  page: number;
  pageSize: PageSize;
  total: number;
  onPage: (page: number) => void;
  onPageSize: (size: PageSize) => void;
}) {
  const { t } = useTranslation();
  const pages = pageCount(total, pageSize);
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(page * pageSize, total);
  const nav = [
    { icon: ChevronFirst, to: 1, label: "first" },
    { icon: ChevronLeft, to: page - 1, label: "prev" },
    { icon: ChevronRight, to: page + 1, label: "next" },
    { icon: ChevronLast, to: pages, label: "last" },
  ];
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t px-3 py-2 text-sm" data-testid="pager">
      <div className="flex items-center gap-2 text-muted-foreground">
        <span>{t("table.page_size")}</span>
        <Select value={String(pageSize)} onValueChange={(v) => onPageSize(Number(v) as PageSize)}>
          <SelectTrigger size="sm" className="w-auto" aria-label={t("table.page_size")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n === 0 ? t("table.page_all") : t("table.page_n", { count: n })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <span className="tabular-nums" data-testid="page-range">
        {t("table.page_range", { from, to, total })}
      </span>
      <div className="flex items-center gap-1">
        {nav.map(({ icon: Icon, to: target, label }) => (
          <Button
            key={label}
            variant="ghost"
            size="icon"
            className="size-8"
            disabled={target < 1 || target > pages || target === page}
            onClick={() => onPage(target)}
            data-page={label}
          >
            <Icon />
          </Button>
        ))}
      </div>
    </div>
  );
}
