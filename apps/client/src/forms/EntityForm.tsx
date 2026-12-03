// A form for any entity: JSON Schema from the manifest, layout from the UI
// schema, controls from ./renderers, labels and errors from i18next.
import { Actions, UPDATE_DATA, type JsonSchema, type Middleware, type UISchemaElement, type ValidationMode } from "@jsonforms/core";
import { JsonForms } from "@jsonforms/react";
import { useMemo } from "react";

import type { EntitySpec } from "@/lib/manifest";
import { useTranslation } from "react-i18next";

import { createAjv } from "@/db/validation";
import { entitySpec } from "@/lib/manifest";
import { applyLinks, collectLinks } from "./links";
import { renderers } from "./renderers";
import { makeErrorTranslator, makeTranslator } from "./translate";

// JSON Forms recompiles the schema; addUsedSchema:false avoids "$id already exists".
const ajv = createAjv({ addUsedSchema: false });

export type FormData = Record<string, unknown>;

export function EntityForm(props: {
  entity: string;
  uischema: UISchemaElement;
  data: FormData;
  onChange: (data: FormData, hasErrors: boolean) => void;
  showErrors: boolean;
}) {
  const { t, i18n } = useTranslation();
  const spec = entitySpec(props.entity);
  const links = useMemo(() => collectLinks(props.uischema), [props.uischema]);
  const translator = useMemo(
    () => ({ locale: i18n.language, translate: makeTranslator(t, props.entity), translateError: makeErrorTranslator(t) }),
    [t, i18n.language, props.entity],
  );
  const middleware = useMemo(() => linkMiddleware(spec, links), [spec, links]);
  const mode: ValidationMode = props.showErrors ? "ValidateAndShow" : "ValidateAndHide";

  return (
    <JsonForms
      schema={spec.schema as JsonSchema}
      uischema={props.uischema}
      data={props.data}
      renderers={renderers}
      ajv={ajv}
      i18n={translator}
      config={{ entity: props.entity }}
      validationMode={mode}
      middleware={middleware}
      onChange={({ data, errors }) => props.onChange(data as FormData, Boolean(errors?.length))}
    />
  );
}

/**
 * Recomputes linked fields inside JSON Forms' reducer, in the same update as
 * the edit, so the form shows and validates the derived value immediately.
 */
function linkMiddleware(spec: EntitySpec, links: ReturnType<typeof collectLinks>): Middleware {
  const scaleOf = (field: string) => spec.fields.find((f) => f.name === field)?.scale ?? 2;
  return (state, action, reducer) => {
    const next = reducer(state, action);
    if (action.type !== UPDATE_DATA || !links.length) return next;
    const linked = applyLinks((state.data ?? {}) as FormData, (next.data ?? {}) as FormData, links, scaleOf);
    if (linked === next.data) return next;
    return reducer(
      next,
      Actions.updateCore(linked, next.schema, next.uischema, {
        ajv: next.ajv,
        validationMode: next.validationMode,
        additionalErrors: next.additionalErrors,
      }),
    );
  };
}
