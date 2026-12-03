const locales: Record<string, string> = { uk: "uk-UA", en: "en-GB" };

export function formatNumber(value: unknown, lang: string, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return new Intl.NumberFormat(locales[lang] ?? lang, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(value);
}

export function formatMoney(value: unknown, currency: string, lang: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return new Intl.NumberFormat(locales[lang] ?? lang, { style: "currency", currency, maximumFractionDigits: 0 }).format(value);
}
