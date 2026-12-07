import type { CurrencyCode } from "./money";

export interface Country {
  code: string;
  name: string;
  /** Cómo se llama la identificación fiscal de una empresa en ese país. */
  taxIdLabel: string;
  /** Monedas que se proponen al configurar la caja: la primera es la principal. */
  currencies: readonly CurrencyCode[];
}

/** Países en los que se puede configurar una clínica. "OTRO" sirve para cualquier otro. */
export const COUNTRIES = [
  { code: "VE", name: "Venezuela", taxIdLabel: "RIF", currencies: ["USD", "VES"] },
  { code: "CO", name: "Colombia", taxIdLabel: "NIT", currencies: ["COP"] },
  { code: "US", name: "Estados Unidos", taxIdLabel: "EIN", currencies: ["USD"] },
  { code: "MX", name: "México", taxIdLabel: "RFC", currencies: ["MXN"] },
  { code: "AR", name: "Argentina", taxIdLabel: "CUIT", currencies: ["ARS", "USD"] },
  { code: "CL", name: "Chile", taxIdLabel: "RUT", currencies: ["CLP"] },
  { code: "PE", name: "Perú", taxIdLabel: "RUC", currencies: ["PEN", "USD"] },
  { code: "EC", name: "Ecuador", taxIdLabel: "RUC", currencies: ["USD"] },
  { code: "BR", name: "Brasil", taxIdLabel: "CNPJ", currencies: ["BRL"] },
  { code: "BO", name: "Bolivia", taxIdLabel: "NIT", currencies: ["BOB", "USD"] },
  { code: "UY", name: "Uruguay", taxIdLabel: "RUT", currencies: ["UYU", "USD"] },
  { code: "PY", name: "Paraguay", taxIdLabel: "RUC", currencies: ["PYG"] },
  { code: "DO", name: "República Dominicana", taxIdLabel: "RNC", currencies: ["DOP", "USD"] },
  { code: "GT", name: "Guatemala", taxIdLabel: "NIT", currencies: ["GTQ"] },
  { code: "CR", name: "Costa Rica", taxIdLabel: "Cédula jurídica", currencies: ["CRC", "USD"] },
  { code: "HN", name: "Honduras", taxIdLabel: "RTN", currencies: ["HNL"] },
  { code: "NI", name: "Nicaragua", taxIdLabel: "RUC", currencies: ["NIO", "USD"] },
  { code: "PA", name: "Panamá", taxIdLabel: "RUC", currencies: ["USD"] },
  { code: "SV", name: "El Salvador", taxIdLabel: "NIT", currencies: ["USD"] },
  { code: "ES", name: "España", taxIdLabel: "NIF", currencies: ["EUR"] },
  { code: "OTRO", name: "Otro país", taxIdLabel: "Identificación fiscal", currencies: [] },
] as const satisfies readonly Country[];

export type CountryCode = (typeof COUNTRIES)[number]["code"];
export const COUNTRY_CODES = COUNTRIES.map((c) => c.code) as [CountryCode, ...CountryCode[]];

/** Datos de un país; un código desconocido se trata como "otro país". */
export function country(code: string): Country {
  return COUNTRIES.find((c) => c.code === code) ?? COUNTRIES[COUNTRIES.length - 1]!;
}
