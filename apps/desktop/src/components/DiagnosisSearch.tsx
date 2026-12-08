import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { useTRPC } from "../lib/api";
import { Input, cn } from "./ui";

/**
 * Campo del diagnóstico con buscador CIE-10: mientras se escribe sugiere diagnósticos del catálogo
 * (por nombre o por código) y, al elegir uno, llena el texto y el código. Escribir un diagnóstico
 * que no está en el catálogo sigue siendo válido: las sugerencias nunca son obligatorias.
 */
export default function DiagnosisSearch({
  value,
  onText,
  onPick,
  label,
  className,
  listClassName,
}: {
  value: string;
  onText: (text: string) => void;
  onPick: (picked: { code: string; text: string }) => void;
  label: string;
  className?: string;
  /** Clases de la lista de sugerencias (su lugar en la cuadrícula de la fila). */
  listClassName?: string;
}) {
  const trpc = useTRPC();
  const listId = useId();
  const [focused, setFocused] = useState(false);
  /** Lo último elegido o descartado: no se vuelve a sugerir hasta que el texto cambie. */
  const [settled, setSettled] = useState(value);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);

  // Espera a que la persona deje de escribir antes de buscar.
  useEffect(() => {
    const id = setTimeout(() => setQ(value.trim()), 180);
    return () => clearTimeout(id);
  }, [value]);

  const searching = focused && value !== settled && q.length >= 2;
  const results = useQuery(trpc.cie10.search.queryOptions({ q, limit: 8 }, { enabled: searching, placeholderData: keepPreviousData, staleTime: 5 * 60_000 }));
  const items = searching ? (results.data ?? []) : [];
  const open = items.length > 0;

  useEffect(() => setActive(0), [q]);

  const pick = (index: number) => {
    const item = items[index];
    if (!item) return;
    // El diagnóstico admite hasta 200 caracteres; unas pocas descripciones del catálogo son más largas.
    const text = item.text.slice(0, 200);
    setSettled(text);
    onPick({ code: item.code, text });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Escape") {
      // Solo cierra las sugerencias; el texto escrito se conserva.
      e.preventDefault();
      e.stopPropagation();
      setSettled(value);
    }
  };

  return (
    <>
      <Input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder="Diagnóstico o código CIE-10"
        value={value}
        onChange={(e) => onText(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        maxLength={200}
        className={className}
      />
      {open ? (
        <ul id={listId} role="listbox" aria-label="Sugerencias del catálogo CIE-10" className={cn("animate-fade overflow-hidden rounded-2xl bg-surface p-1.5 ring-1 ring-line", listClassName)}>
          {items.map((item, index) => (
            <li
              key={item.code}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              // Evita que el campo pierda el foco (y se cierre la lista) antes de registrar la elección.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(index)}
              className={cn("flex cursor-pointer select-none items-start gap-3 rounded-xl px-3 py-2.5 text-[15px] sm:py-2", index === active && "bg-field")}
            >
              <span className="tabular w-14 shrink-0 pt-px text-[13px] font-semibold">{item.code}</span>
              <span className="min-w-0 flex-1 leading-snug">{item.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
