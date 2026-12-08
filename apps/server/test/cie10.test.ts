import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatCie10 } from "@nuhealth/shared";
import { cie10Size, parseCatalog, searchCie10 } from "../src/lib/cie10";
import { makeEnv, setupClinic, type TestEnv } from "./helpers";

describe("catálogo CIE-10", () => {
  it("pone el punto del código", () => {
    expect(formatCie10("E119")).toBe("E11.9");
    expect(formatCie10("e11.9")).toBe("E11.9");
    expect(formatCie10("J00")).toBe("J00");
  });

  it("carga el catálogo completo", () => {
    expect(cie10Size()).toBeGreaterThan(12_000);
  });

  it("busca por código, con o sin punto, y muestra primero la categoría", () => {
    const byCode = searchCie10("e11");
    expect(byCode[0]).toMatchObject({ code: "E11" });
    expect(byCode.every((r) => r.code.startsWith("E11"))).toBe(true);
    expect(searchCie10("E11.9")[0]).toMatchObject({ code: "E11.9" });
    expect(searchCie10("i10")[0]?.text).toMatch(/Hipertensión esencial/);
  });

  it("busca por palabras sin importar acentos, mayúsculas ni orden", () => {
    const results = searchCie10("HIPERTENSION esencial");
    expect(results.some((r) => r.code === "I10")).toBe(true);
    expect(searchCie10("aguda faringitis").some((r) => r.code.startsWith("J02"))).toBe(true);
    expect(searchCie10("asma")[0]).toMatchObject({ code: "J45", text: "Asma" });
  });

  it("no devuelve nada si no hay texto o si nada coincide, y respeta el límite", () => {
    expect(searchCie10("   ")).toEqual([]);
    expect(searchCie10("zzzzqqq")).toEqual([]);
    expect(searchCie10("tumor", 5)).toHaveLength(5);
  });

  it("ignora las líneas mal formadas del archivo", () => {
    const entries = parseCatalog("A00\tCólera\nsin tabulador\n\tsin código\nA009\tCólera, no especificado\n");
    expect(entries.map((e) => e.code)).toEqual(["A00", "A00.9"]);
    expect(searchCie10("colera", 20, entries)).toHaveLength(2);
  });
});

describe("catálogo CIE-10 en la API", () => {
  let env: TestEnv;
  let admin: string;

  beforeAll(async () => {
    env = await makeEnv();
    admin = await setupClinic(env);
  });
  afterAll(() => env.close());

  it("lo consulta quien ve la historia clínica", async () => {
    const api = await env.callerFor(admin);
    expect((await api.cie10.info()).size).toBeGreaterThan(12_000);
    const results = await api.cie10.search({ q: "diabetes mellitus", limit: 5 });
    expect(results).toHaveLength(5);
    expect(results[0]?.code).toMatch(/^[A-Z]\d{2}/);
  });

  it("no lo consulta quien no tiene sesión ni un rol sin acceso a la historia", async () => {
    await expect((await env.callerFor()).cie10.search({ q: "asma" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const api = await env.callerFor(admin);
    await api.users.create({ fullName: "Carla Caja", username: "caja1", role: "caja", password: "ClaveSegura2026", specialty: "", professionalId: "" });
    const { token } = await (await env.callerFor()).auth.login({ username: "caja1", password: "ClaveSegura2026" });
    await expect((await env.callerFor(token)).cie10.search({ q: "asma" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
