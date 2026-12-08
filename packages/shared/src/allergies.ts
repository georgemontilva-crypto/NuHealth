/**
 * Alertas de alergia al recetar y despachar.
 *
 * Las alergias del paciente son texto libre ("Penicilina, AINES"). Aquí se compara ese texto con
 * el nombre de cada medicamento de tres formas:
 *   - directa: el medicamento aparece tal cual entre las alergias;
 *   - grupo: el paciente es alérgico a un grupo (o a otro fármaco del grupo) y el medicamento pertenece a él;
 *   - cruzada: grupos distintos con reacción cruzada conocida (penicilinas y cefalosporinas).
 *
 * Es una ayuda, no una garantía: solo reconoce los grupos de esta lista y los nombres que
 * coincidan por escrito. No reemplaza revisar las alergias ni el criterio de quien receta.
 */

export interface DrugGroup {
  name: string;
  /** Formas en que la gente escribe la alergia al grupo. */
  aliases: string[];
  /** Fármacos del grupo (raíz del nombre, sin acentos). */
  drugs: string[];
  /** Grupos con reacción cruzada conocida. */
  cross?: string[];
}

export const DRUG_GROUPS: DrugGroup[] = [
  {
    name: "penicilinas",
    aliases: ["penicilina", "penicilinas", "betalactamico", "betalactamicos", "beta lactamico", "beta lactamicos"],
    drugs: ["penicilina", "bencilpenicilina", "amoxicilina", "ampicilina", "sultamicilina", "oxacilina", "cloxacilina", "dicloxacilina", "piperacilina", "amoxiclav"],
    cross: ["cefalosporinas"],
  },
  {
    name: "cefalosporinas",
    aliases: ["cefalosporina", "cefalosporinas"],
    drugs: ["cefalexina", "cefadroxilo", "cefazolina", "cefalotina", "cefuroxima", "cefaclor", "ceftriaxona", "cefotaxima", "cefixima", "ceftazidima", "cefepime", "cefepima", "cefoperazona"],
    cross: ["penicilinas"],
  },
  {
    name: "sulfas",
    aliases: ["sulfa", "sulfas", "sulfamida", "sulfamidas", "sulfonamida", "sulfonamidas"],
    drugs: ["sulfametoxazol", "cotrimoxazol", "trimetoprim sulfametoxazol", "trimetoprima sulfametoxazol", "sulfadiazina", "sulfasalazina", "bactrim"],
  },
  {
    name: "antiinflamatorios no esteroideos (AINE)",
    aliases: ["aine", "aines", "antiinflamatorio", "antiinflamatorios", "antiinflamatorios no esteroideos"],
    drugs: [
      "aspirina",
      "acido acetilsalicilico",
      "ibuprofeno",
      "diclofenac",
      "diclofenaco",
      "naproxeno",
      "ketoprofeno",
      "dexketoprofeno",
      "ketorolaco",
      "meloxicam",
      "piroxicam",
      "indometacina",
      "celecoxib",
      "etoricoxib",
      "nimesulida",
    ],
  },
  { name: "pirazolonas", aliases: ["pirazolona", "pirazolonas"], drugs: ["dipirona", "metamizol", "novalgina"] },
  { name: "macrólidos", aliases: ["macrolido", "macrolidos"], drugs: ["eritromicina", "azitromicina", "claritromicina"] },
  {
    name: "quinolonas",
    aliases: ["quinolona", "quinolonas", "fluoroquinolona", "fluoroquinolonas"],
    drugs: ["ciprofloxacina", "ciprofloxacino", "levofloxacina", "levofloxacino", "moxifloxacina", "moxifloxacino", "norfloxacina", "norfloxacino", "ofloxacina"],
  },
  { name: "aminoglucósidos", aliases: ["aminoglucosido", "aminoglucosidos"], drugs: ["gentamicina", "amikacina", "tobramicina", "estreptomicina", "neomicina"] },
  { name: "tetraciclinas", aliases: ["tetraciclina", "tetraciclinas"], drugs: ["tetraciclina", "doxiciclina", "minociclina"] },
  {
    name: "opioides",
    aliases: ["opioide", "opioides", "opiaceo", "opiaceos"],
    drugs: ["morfina", "codeina", "tramadol", "fentanilo", "oxicodona", "meperidina", "nalbufina"],
  },
  {
    name: "anestésicos locales",
    aliases: ["anestesico local", "anestesicos locales", "anestesia local"],
    drugs: ["lidocaina", "bupivacaina", "mepivacaina", "articaina", "procaina"],
  },
];

export type AllergyMatch = "directa" | "grupo" | "cruzada";

export interface AllergyWarning {
  /** Medicamento tal como se escribió. */
  drug: string;
  match: AllergyMatch;
  /** Mensaje listo para mostrar. */
  message: string;
}

/** Minúsculas, sin acentos y sin signos: "Ácido acetil-salicílico" → "acido acetil salicilico". */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Palabras que no dicen nada sobre a qué es alérgico el paciente. */
const NOISE = new Set(["alergia", "alergias", "alergico", "alergica", "reaccion", "niega", "ninguna", "ninguno", "conocida", "conocidas", "medicamentos", "medicamento", "sin", "con", "los", "las", "del", "por", "que", "para", "tipo", "grupo", "todos", "todas", "otros", "leve", "grave", "severa", "rash", "urticaria", "anafilaxia", "edema", "acido", "sodico", "sodica", "potasico", "clorhidrato", "sulfato", "fosfato", "vitamina", "vitaminas", "complejo", "crema", "jarabe", "tableta", "tabletas", "capsula", "capsulas", "ampolla", "gotas"]);

/**
 * Dos palabras nombran lo mismo si son iguales, si solo cambia el plural, o si una es el comienzo
 * de la otra y es larga ("diclofenac" y "diclofenaco"). Con palabras cortas no se adivina:
 * "sulfa" no es "sulfato".
 */
function sameWord(a: string, b: string): boolean {
  if (a === b || `${a}s` === b || a === `${b}s`) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 7 && long.startsWith(short);
}

const hasPhrase = (text: string, phrase: string) => ` ${text} `.includes(` ${phrase} `);
/** Un fármaco aparece en un texto si alguna palabra empieza por su nombre ("amoxicilina" en "amoxicilina/clavulánico"). */
const mentionsDrug = (text: string, drug: string) => (drug.includes(" ") ? hasPhrase(text, drug) : text.split(" ").some((word) => word.startsWith(drug)));

const groupsOfText = (text: string) => DRUG_GROUPS.filter((g) => g.aliases.some((alias) => hasPhrase(text, alias)) || g.drugs.some((drug) => mentionsDrug(text, drug)));
const groupsOfDrug = (text: string) => DRUG_GROUPS.filter((g) => g.drugs.some((drug) => mentionsDrug(text, drug)));

/**
 * Compara los medicamentos con las alergias registradas del paciente.
 * Devuelve como mucho una alerta por medicamento: la más directa que encuentre.
 */
export function allergyWarnings(allergies: string | null | undefined, drugs: readonly string[]): AllergyWarning[] {
  const text = fold(allergies ?? "");
  if (!text) return [];
  const allergyWords = text.split(" ").filter((word) => word.length >= 4 && !NOISE.has(word));
  const allergicGroups = groupsOfText(text);
  const warnings: AllergyWarning[] = [];

  for (const drug of drugs) {
    const name = fold(drug);
    if (!name) continue;
    const drugWords = name.split(" ").filter((word) => word.length >= 4 && !/^\d/.test(word));

    const direct = drugWords.find((word) => allergyWords.some((a) => sameWord(a, word)));
    if (direct) {
      warnings.push({ drug, match: "directa", message: `${drug}: el paciente tiene registrada alergia a este medicamento.` });
      continue;
    }
    const own = groupsOfDrug(name);
    const sameGroup = own.find((g) => allergicGroups.includes(g));
    if (sameGroup) {
      warnings.push({ drug, match: "grupo", message: `${drug}: pertenece a ${sameGroup.name}, y el paciente tiene registrada alergia a ese grupo.` });
      continue;
    }
    const cross = own.find((g) => g.cross?.some((other) => allergicGroups.some((a) => a.name === other)));
    if (cross) {
      const other = allergicGroups.find((a) => cross.cross?.includes(a.name));
      warnings.push({ drug, match: "cruzada", message: `${drug}: posible reacción cruzada. Pertenece a ${cross.name} y el paciente tiene registrada alergia a ${other?.name ?? "un grupo relacionado"}.` });
    }
  }
  return warnings;
}
