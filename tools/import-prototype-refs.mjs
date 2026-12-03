#!/usr/bin/env node
// One-time import of the reference lists hard-coded in the HTML prototype
// ("Реєстр земельних ділянок.html") into seed files under schemas/seed/.
//
//   node tools/import-prototype-refs.mjs "<path to prototype .html>"
//
// The prototype's constants are JSON-shaped literals, so they are parsed with
// JSON.parse (the HTML is never executed). English names are produced by the
// official Ukrainian transliteration (KMU resolution No. 55, 2010) and are
// meant to be reviewed; the КАТОТТГ codifier import will replace admin units.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SEED_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "schemas", "seed");
// Fixed namespace for deterministic UUIDv5 ids of admin units.
const ADMIN_UNIT_NS = "6f1c3d1e-5a0b-4c8e-9a51-6c0f7d6a2b10";

function readConst(src, name) {
  const head = `const ${name} = `;
  const start = src.indexOf(head);
  if (start < 0) throw new Error(`constant ${name} not found`);
  const open = start + head.length;
  const closer = src[open] === "{" ? "\n};" : "\n];";
  return JSON.parse(src.slice(open, src.indexOf(closer, open) + 2));
}

function uuidv5(name, namespace) {
  const ns = Buffer.from(namespace.replaceAll("-", ""), "hex");
  const hash = createHash("sha1").update(ns).update(name, "utf8").digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.subarray(0, 16).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z",
  и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
  щ: "shch", ь: "", ю: "iu", я: "ia", "'": "", "’": "",
};
const WORD_START = { є: "ye", ї: "yi", й: "y", ю: "yu", я: "ya" };

function transliterate(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const lower = ch.toLowerCase();
    const atStart = i === 0 || !/\p{L}|['’]/u.test(text[i - 1]);
    let latin;
    if (lower === "г" && text[i - 1]?.toLowerCase() === "з") latin = "gh";
    else if (atStart && WORD_START[lower]) latin = WORD_START[lower];
    else latin = TRANSLIT[lower] ?? ch;
    out += ch !== lower && latin ? latin[0].toUpperCase() + latin.slice(1) : latin;
  }
  return out;
}

const SETTLEMENT_PREFIX = [
  ["м. ", "city"],
  ["с-ще ", "settlement"],
  ["смт ", "settlement"],
  ["с. ", "village"],
];

function settlementKind(label) {
  for (const [prefix, kind] of SETTLEMENT_PREFIX) {
    if (label.startsWith(prefix)) return { kind, name: label.slice(prefix.length) };
  }
  return { kind: null, name: label };
}

function englishUnit(uk, level) {
  const words = { район: "raion", область: "oblast" };
  let en = uk.split(" ").map((w) => words[w] ?? transliterate(w)).join(" ");
  if (level === "hromada") en = en.replace(/\s*\(.*\)$/, "") + " hromada";
  return en;
}

function buildAdminUnits(geo) {
  const rows = [];
  const add = (path, row) => {
    const id = uuidv5(path.join("/"), ADMIN_UNIT_NS);
    rows.push({ id, sort: rows.length, ...row });
    return id;
  };

  const oblastName = "Київська область";
  const oblastId = add([oblastName], {
    parent_id: null, level: "oblast", kind: null,
    name: { uk: oblastName, en: "Kyiv oblast" },
  });

  for (const [top, children] of Object.entries(geo)) {
    const isKyiv = top === "м. Київ";
    const topPath = isKyiv ? [top] : [oblastName, top];
    const topId = add(topPath, isKyiv
      ? { parent_id: null, level: "city", kind: "city", name: { uk: "Київ", en: "Kyiv" } }
      : { parent_id: oblastId, level: "raion", kind: null, name: { uk: top, en: englishUnit(top, "raion") } });

    for (const [middle, settlements] of Object.entries(children)) {
      const level = isKyiv ? "city_district" : "hromada";
      const kind = isKyiv ? null
        : middle.includes("міська") ? "city" : middle.includes("селищна") ? "settlement" : "village";
      const ukName = isKyiv ? middle : middle.replace(/\s*\(.*\)$/, "");
      const middleId = add([...topPath, middle], {
        parent_id: topId, level, kind,
        name: { uk: ukName, en: isKyiv ? englishUnit(middle, level).replace("raion", "district") : englishUnit(middle, level) },
      });
      for (const label of settlements) {
        const { kind: sKind, name } = settlementKind(label);
        add([...topPath, middle, label], {
          parent_id: middleId, level: "settlement", kind: sKind,
          name: { uk: name, en: transliterate(name) },
        });
      }
    }
  }
  return rows;
}

const OWNERSHIP_EN = {
  "Приватна власність": ["private", "Private property"],
  "Комунальна власність": ["communal", "Communal property"],
  "Державна власність": ["state", "State property"],
  "Колективна власність": ["collective", "Collective property"],
};

const CATEGORY_EN = [
  ["agricultural", "Agricultural land"],
  ["residential_public", "Residential and public development land"],
  ["nature_protection", "Nature reserve and other environmental protection land"],
  ["health", "Health-improvement land"],
  ["recreational", "Recreational land"],
  ["historical_cultural", "Historical and cultural land"],
  ["forestry", "Forestry land"],
  ["water_fund", "Water fund land"],
  ["industry_transport", "Industry, transport, electronic communications, energy, defence and other land"],
];

// КВЦПЗ section -> land category it normally belongs to (16–19 apply to any category).
const SECTION_CATEGORY = {
  "01": "agricultural", "02": "residential_public", "03": "residential_public",
  "04": "nature_protection", "05": "nature_protection", "06": "health", "07": "recreational",
  "08": "historical_cultural", "09": "forestry", "10": "water_fund", "11": "industry_transport",
  "12": "industry_transport", "13": "industry_transport", "14": "industry_transport",
  "15": "industry_transport",
};

const SECTION_EN = {
  "01": "Agricultural land", "02": "Residential development land", "03": "Public development land",
  "04": "Nature reserve fund land", "05": "Other environmental protection land",
  "06": "Health-improvement land", "07": "Recreational land", "08": "Historical and cultural land",
  "09": "Forestry land", "10": "Water fund land", "11": "Industrial land", "12": "Transport land",
  "13": "Electronic communications land", "14": "Energy land", "15": "Defence land",
  "16": "Reserve land", "17": "Public use land", "18": "Public use land (cemeteries, crematoria)",
  "19": "Land for the purposes of sections 16.00–18.00",
};

function buildPurposes(classifier) {
  const rows = [];
  for (const [sectionLabel, items] of Object.entries(classifier)) {
    const [, code, name] = /^(\d{2})\.\s+(.+)$/.exec(sectionLabel);
    rows.push({
      id: code, parent_id: null, level: "section", sort: rows.length,
      land_category_id: SECTION_CATEGORY[code] ?? null,
      name: { uk: name, en: SECTION_EN[code] },
    });
    for (const item of items) {
      const [, itemCode, itemName] = /^(\d{2}\.\d{2})\s+—\s+(.+)$/.exec(item);
      rows.push({
        id: itemCode, parent_id: code, level: "type", sort: rows.length,
        land_category_id: SECTION_CATEGORY[code] ?? null,
        name: { uk: itemName },
      });
    }
  }
  return rows;
}

function writeSeed(entity, rows) {
  const file = join(SEED_DIR, `${entity}.json`);
  writeFileSync(file, JSON.stringify({ entity, rows }, null, 2) + "\n");
  console.log(`${file}: ${rows.length} rows`);
}

const htmlPath = process.argv[2];
if (!htmlPath) {
  console.error("usage: node tools/import-prototype-refs.mjs <prototype.html>");
  process.exit(1);
}
const src = readFileSync(htmlPath, "utf8");

writeSeed("admin_unit", buildAdminUnits(readConst(src, "KYIV_GEO")));
writeSeed("ownership_form", readConst(src, "OWNERSHIP_FORMS").map((uk, sort) => {
  const [id, en] = OWNERSHIP_EN[uk];
  return { id, sort, name: { uk, en } };
}));
writeSeed("land_category", readConst(src, "LAND_CATEGORIES").map((uk, sort) => {
  const [id, en] = CATEGORY_EN[sort];
  return { id, sort, name: { uk, en } };
}));
writeSeed("land_purpose", buildPurposes(readConst(src, "PURPOSE_CLASSIFIER")));
