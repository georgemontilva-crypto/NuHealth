import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { formatCie10 } from "@nuhealth/shared";
import { serverRoot } from "../paths";

/**
 * Catálogo CIE-10 en español. Vive en un archivo de texto junto al servidor (catalog/cie10.tsv,
 * una línea por código: "E119<tab>Descripción") y se busca en memoria: son unos 14.000 códigos,
 * así que no hace falta una tabla ni entra en los respaldos.
 */
export interface Cie10Entry {
  /** Código con punto: "E11.9". */
  code: string;
  text: string;
}

interface Indexed extends Cie10Entry {
  /** Código sin punto y en mayúsculas: "E119". */
  plain: string;
  /** Descripción en minúsculas y sin acentos, para comparar. */
  folded: string;
}

/** Minúsculas y sin acentos: "Faringitis crónica" → "faringitis cronica". */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function parseCatalog(content: string): Indexed[] {
  const entries: Indexed[] = [];
  for (const line of content.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const plain = line.slice(0, tab).trim().toUpperCase();
    const text = line.slice(tab + 1).trim();
    if (!plain || !text) continue;
    entries.push({ plain, code: formatCie10(plain), text, folded: fold(text) });
  }
  return entries;
}

let cache: Indexed[] | null = null;

/** Catálogo cargado (se lee una sola vez). Sin archivo, queda vacío y el diagnóstico se escribe a mano. */
function catalog(): Indexed[] {
  if (cache) return cache;
  const file = process.env.NUHEALTH_CIE10_FILE ?? path.join(serverRoot, "catalog", "cie10.tsv");
  cache = existsSync(file) ? parseCatalog(readFileSync(file, "utf8")) : [];
  return cache;
}

export function cie10Size(): number {
  return catalog().length;
}

/**
 * Busca por código ("e11", "E11.9") o por palabras de la descripción, sin importar acentos ni
 * mayúsculas ("diabetes insulino"). Todas las palabras deben aparecer. Primero salen los códigos
 * que empiezan por lo escrito; después, las descripciones que empiezan por la primera palabra y
 * las más cortas (las categorías generales antes que sus variantes).
 */
export function searchCie10(query: string, limit = 20, entries: Indexed[] = catalog()): Cie10Entry[] {
  const terms = fold(query).split(/\s+/).filter(Boolean).slice(0, 6);
  if (terms.length === 0) return [];
  const asCode = terms.length === 1 ? terms[0]!.replace(/\./g, "").toUpperCase() : "";
  const looksLikeCode = /^[A-Z]\d{1,3}$/.test(asCode) || /^[A-Z]\d{2}X$/.test(asCode);

  const scored: { entry: Indexed; score: number }[] = [];
  for (const entry of entries) {
    if (looksLikeCode && entry.plain.startsWith(asCode)) {
      scored.push({ entry, score: entry.plain.length });
      continue;
    }
    if (!terms.every((term) => entry.folded.includes(term))) continue;
    const starts = entry.folded.startsWith(terms[0]!) ? 0 : 1000;
    const wholeWords = terms.every((term) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}`).test(entry.folded)) ? 0 : 500;
    // Una categoría de tres caracteres (E11) es lo que más se busca: gana a sus variantes de largo parecido.
    const category = entry.plain.length === 3 ? 0 : 25;
    scored.push({ entry, score: 100 + starts + wholeWords + category + Math.min(entry.folded.length, 400) });
  }
  scored.sort((a, b) => a.score - b.score || (a.entry.plain < b.entry.plain ? -1 : 1));
  return scored.slice(0, limit).map(({ entry }) => ({ code: entry.code, text: entry.text }));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
