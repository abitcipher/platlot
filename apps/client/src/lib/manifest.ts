// Runtime view of generated/manifest.json: the single description of every
// entity (table, sync rules, fields, JSON Schema) produced from schemas/.
import manifestJson from "@generated/manifest.json";

export type JsonType = "string" | "number" | "integer" | "boolean" | "object" | "array";

export interface FieldSpec {
  name: string;
  jsonType: JsonType;
  format: string | null;
  sqlType: string;
  nullable: boolean;
  required: boolean;
  reference?: string;
  index?: "plain" | "unique";
  enumValues?: string[];
  i18n?: boolean;
  sensitive?: boolean;
  scale?: number;
  blob?: unknown;
  default?: unknown;
}

export interface EntitySpec {
  name: string;
  table: string;
  kind: "reference" | "data";
  sync: { direction: "pull" | "both" | "none"; scope: "global" | "workspace"; conflict: "field_lww" | "server_wins" };
  softDelete: boolean;
  display: string;
  order: string[];
  tree?: string | null;
  fields: FieldSpec[];
  systemColumns: string[];
  schema: Record<string, unknown>;
}

export interface Manifest {
  version: string;
  entities: EntitySpec[];
}

export const manifest = manifestJson as unknown as Manifest;

const byName = new Map(manifest.entities.map((e) => [e.name, e]));

export function entitySpec(name: string): EntitySpec {
  const spec = byName.get(name);
  if (!spec) throw new Error(`unknown entity ${name}`);
  return spec;
}

export function referenceEntities(): EntitySpec[] {
  return manifest.entities.filter((e) => e.kind === "reference");
}
