// Connects JSON Forms' i18n hooks to i18next and the schema label keys.
import type { ErrorTranslator, Translator } from "@jsonforms/core";
import type { TFunction } from "i18next";

/**
 * JSON Forms asks for "<key>.label" / "<key>.description", where key is the
 * UI schema's "i18n" or the property path. We look up, in order:
 * the key itself, then field.<entity>.<key>. Hints come only from hint.<key>:
 * schema "description"s are notes for developers (often English), never shown.
 */
export function makeTranslator(t: TFunction, entity: string): Translator {
  const translate = (key: string, defaultMessage?: string): string | undefined => {
    const [base, part] = splitPart(key);
    if (part === "description") {
      const hint = `hint.${base}`;
      return t(hint, { defaultValue: "" });
    }
    for (const candidate of [base, `field.${entity}.${base}`]) {
      const v = t(candidate, { defaultValue: "" });
      if (v) return v;
    }
    return defaultMessage;
  };
  return translate as Translator;
}

function splitPart(key: string): [string, string | null] {
  const m = /^(.*)\.(label|description)$/.exec(key);
  return m ? [m[1]!, m[2]!] : [key, null];
}

export function makeErrorTranslator(t: TFunction): ErrorTranslator {
  return (error) => t(`error.${error.keyword}`, { defaultValue: error.message ?? error.keyword, ...error.params });
}
