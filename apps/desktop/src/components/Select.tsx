import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Popover } from "./Popover";
import { cn } from "./ui";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

interface SelectProps<T extends string> {
  value: T | "";
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** Nombre para lectores de pantalla y título de la hoja en teléfonos. */
  label?: string;
}

/**
 * Desplegable propio, con el mismo aspecto que el resto de los campos.
 * Teclado: flechas, Inicio/Fin, Enter para elegir, Escape para cerrar, y letras para saltar a una opción.
 */
export default function Select<T extends string>({ value, onChange, options, placeholder = "Seleccionar", disabled, className, label }: SelectProps<T>) {
  const anchor = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef({ text: "", at: 0 });

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];

  const show = () => {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    setOpen(false);
    anchor.current?.focus();
  };

  // Mantiene a la vista la opción activa al abrir y al moverse con el teclado.
  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    if (e.key === "Escape") {
      // Solo cierra el desplegable, no la ventana que lo contiene.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(last, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(last);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (e.key.length === 1) {
      const now = Date.now();
      typed.current = { text: now - typed.current.at > 700 ? e.key : typed.current.text + e.key, at: now };
      const found = options.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text.toLowerCase()));
      if (found >= 0) setActive(found);
    }
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={label}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        className={cn(
          "flex h-12 w-full items-center justify-between gap-2 rounded-2xl bg-field px-4 text-left text-[15px] outline-none ring-1 ring-transparent transition focus-visible:bg-surface focus-visible:ring-ink disabled:opacity-60",
          open && "bg-surface ring-ink",
          className,
        )}
      >
        <span className={cn("min-w-0 truncate", !selected && "text-ink-3")}>{selected?.label ?? placeholder}</span>
        <ChevronDown className={cn("size-[18px] shrink-0 text-ink-3 transition-transform duration-200", open && "rotate-180")} aria-hidden />
      </button>

      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} matchWidth title={label}>
        <ul id={listId} role="listbox" aria-label={label}>
          {options.map((option, index) => {
            const isSelected = index === selectedIndex;
            return (
              <li
                key={option.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setActive(index)}
                // Evita que el botón pierda el foco al tocar la lista.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(index)}
                className={cn(
                  "flex h-12 cursor-pointer select-none items-center justify-between gap-3 rounded-xl px-3 text-[15px] sm:h-10",
                  index === active && "bg-field dark:bg-surface",
                  isSelected && "font-semibold",
                )}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {isSelected ? <Check className="size-4 shrink-0" aria-hidden /> : null}
              </li>
            );
          })}
        </ul>
      </Popover>
    </>
  );
}
