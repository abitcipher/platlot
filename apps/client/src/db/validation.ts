// Row validation with the same JSON Schemas the server uses (from the manifest).
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import { manifest } from "@/lib/manifest";

export interface Violation {
  /** Property name ("" for the whole row). */
  field: string;
  keyword: string;
  message: string;
  params: Record<string, unknown>;
}

export class ValidationError extends Error {
  constructor(readonly violations: Violation[]) {
    super(violations.map((v) => `${v.field || "row"}: ${v.message}`).join("; "));
    this.name = "ValidationError";
  }
}

// x-* keywords are ours; Ajv just has to accept them.
export function createAjv(extra: { addUsedSchema?: boolean } = {}): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true, ...extra });
  addFormats(ajv);
  return ajv;
}

const ajv = createAjv();
const compiled = new Map<string, ValidateFunction>();

function validatorFor(entity: string): ValidateFunction {
  let fn = compiled.get(entity);
  if (!fn) {
    const spec = manifest.entities.find((e) => e.name === entity);
    if (!spec) throw new Error(`unknown entity ${entity}`);
    fn = ajv.compile(spec.schema);
    compiled.set(entity, fn);
  }
  return fn;
}

export function toViolation(e: ErrorObject): Violation {
  const field =
    e.keyword === "required"
      ? String(e.params.missingProperty)
      : e.keyword === "additionalProperties"
        ? String(e.params.additionalProperty)
        : e.instancePath.split("/")[1] ?? "";
  return { field, keyword: e.keyword, message: e.message ?? e.keyword, params: e.params };
}

export function validateRow(entity: string, row: Record<string, unknown>): Violation[] {
  const fn = validatorFor(entity);
  return fn(row) ? [] : (fn.errors ?? []).map(toViolation);
}
