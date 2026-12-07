import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Popover } from "./Popover";
import { CONTROL, cn } from "./ui";

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const WEEKDAYS = ["L", "M", "M", "J", "V", "S", "D"];
const YEARS_PER_PAGE = 12;

const pad = (n: number) => String(n).padStart(2, "0");
const toIso = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;

export function todayIso(): string {
  const now = new Date();
  return toIso(now.getFullYear(), now.getMonth(), now.getDate());
}

/** "1990-05-14" → "14/05/1990". */
const isoToText = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");

/** "14/05/1990" → "1990-05-14", o null si no es una fecha real. */
function textToIso(text: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!match) return null;
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return real && year >= 1900 ? toIso(year, month - 1, day) : null;
}

/** Deja solo dígitos y pone las barras: "14051990" → "14/05/1990". */
function mask(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join("/");
}

interface CalendarProps {
  value: string;
  min?: string;
  max?: string;
  onPick: (iso: string) => void;
  onClear?: () => void;
}

type View = "days" | "months" | "years";

function Calendar({ value, min, max, onPick, onClear }: CalendarProps) {
  const today = todayIso();
  const start = value || (max && max < today ? max : min && min > today ? min : today);
  const [year, setYear] = useState(Number(start.slice(0, 4)));
  const [month, setMonth] = useState(Number(start.slice(5, 7)) - 1);
  const [view, setView] = useState<View>("days");

  const allowed = (iso: string) => (!min || iso >= min) && (!max || iso <= max);
  const yearAllowed = (y: number) => (!min || `${y}-12-31` >= min) && (!max || `${y}-01-01` <= max);
  const monthAllowed = (y: number, m: number) =>
    (!min || toIso(y, m, new Date(y, m + 1, 0).getDate()) >= min) && (!max || toIso(y, m, 1) <= max);

  const pageStart = year - (((year % YEARS_PER_PAGE) + YEARS_PER_PAGE) % YEARS_PER_PAGE);

  const step = (direction: 1 | -1) => {
    if (view === "years") setYear((y) => y + direction * YEARS_PER_PAGE);
    else if (view === "months") setYear((y) => y + direction);
    else {
      const next = new Date(year, month + direction, 1);
      setYear(next.getFullYear());
      setMonth(next.getMonth());
    }
  };

  const title = view === "days" ? `${MONTHS[month]} ${year}` : view === "months" ? String(year) : `${pageStart} – ${pageStart + YEARS_PER_PAGE - 1}`;
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const cell = "grid place-items-center rounded-full text-sm transition disabled:pointer-events-none disabled:opacity-25";

  return (
    <div className="select-none" onMouseDown={(e) => e.preventDefault()}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <button type="button" aria-label="Anterior" onClick={() => step(-1)} className="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-field hover:text-ink">
          <ChevronLeft className="size-[18px]" />
        </button>
        <button
          type="button"
          onClick={() => setView(view === "days" ? "years" : view === "years" ? "days" : "years")}
          className="h-9 rounded-full px-3 text-[15px] font-semibold capitalize hover:bg-field"
          aria-label={`${title}. Cambiar de año`}
        >
          {title}
        </button>
        <button type="button" aria-label="Siguiente" onClick={() => step(1)} className="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-field hover:text-ink">
          <ChevronRight className="size-[18px]" />
        </button>
      </div>

      {view === "years" ? (
        <div className="grid grid-cols-3 gap-1.5">
          {Array.from({ length: YEARS_PER_PAGE }, (_, i) => pageStart + i).map((y) => (
            <button
              key={y}
              type="button"
              disabled={!yearAllowed(y)}
              onClick={() => {
                setYear(y);
                setView("months");
              }}
              className={cn(cell, "tabular h-11", y === year ? "bg-invert font-semibold text-on-invert" : "hover:bg-field")}
            >
              {y}
            </button>
          ))}
        </div>
      ) : view === "months" ? (
        <div className="grid grid-cols-3 gap-1.5">
          {MONTHS.map((name, m) => (
            <button
              key={name}
              type="button"
              disabled={!monthAllowed(year, m)}
              onClick={() => {
                setMonth(m);
                setView("days");
              }}
              className={cn(cell, "h-11 capitalize", m === month ? "bg-invert font-semibold text-on-invert" : "hover:bg-field")}
            >
              {name.slice(0, 3)}
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="mb-1 grid grid-cols-7 justify-items-center text-[11px] font-semibold text-ink-3">
            {WEEKDAYS.map((d, i) => (
              <span key={i} className="grid size-10 place-items-center">
                {d}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 justify-items-center">
            {Array.from({ length: offset }, (_, i) => (
              <span key={`v${i}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
              const iso = toIso(year, month, day);
              return (
                <button
                  key={day}
                  type="button"
                  disabled={!allowed(iso)}
                  onClick={() => onPick(iso)}
                  aria-label={`${day} de ${MONTHS[month]} de ${year}`}
                  aria-pressed={iso === value}
                  className={cn(
                    cell,
                    "tabular size-10",
                    iso === value ? "bg-invert font-semibold text-on-invert" : "hover:bg-field",
                    iso === today && iso !== value && "ring-1 ring-ink",
                  )}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="mt-2 flex items-center justify-between border-t border-line pt-2">
        {onClear ? (
          <button type="button" onClick={onClear} className="h-9 rounded-full px-3 text-[13px] font-medium text-ink-2 hover:bg-field hover:text-ink">
            Borrar
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          disabled={!allowed(today)}
          onClick={() => onPick(today)}
          className="h-9 rounded-full px-3 text-[13px] font-medium hover:bg-field disabled:opacity-30"
        >
          Hoy
        </button>
      </div>
    </div>
  );
}

interface DatePickerProps {
  /** Fecha en formato AAAA-MM-DD, o vacío. */
  value: string;
  onChange: (iso: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  /** Si la fecha es obligatoria, el calendario no ofrece "Borrar". */
  required?: boolean;
  label?: string;
}

/**
 * Campo de fecha propio: se puede escribir (dd/mm/aaaa, las barras se ponen solas) o elegir
 * en el calendario. Tocar el mes y el año permite saltar rápido a otro año, útil para fechas de nacimiento.
 */
export default function DatePicker({ value, onChange, min, max, disabled, required, label = "Fecha" }: DatePickerProps) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(isoToText(value));

  useEffect(() => setText(isoToText(value)), [value]);

  const allowed = (iso: string) => (!min || iso >= min) && (!max || iso <= max);

  const onText = (raw: string) => {
    const next = mask(raw);
    setText(next);
    if (next === "") {
      if (!required) onChange("");
      return;
    }
    const iso = textToIso(next);
    if (iso && allowed(iso)) onChange(iso);
  };

  return (
    <>
      <div ref={anchor} className="relative">
        <input
          value={text}
          onChange={(e) => onText(e.target.value)}
          // Si quedó a medias o fuera de rango, vuelve a mostrar la última fecha válida.
          onBlur={() => setText(isoToText(value))}
          placeholder="dd/mm/aaaa"
          inputMode="numeric"
          autoComplete="off"
          disabled={disabled}
          aria-label={label}
          className={cn(CONTROL, "tabular h-12 pr-12", open && "bg-surface ring-ink")}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          aria-label="Abrir calendario"
          aria-expanded={open}
          className="absolute right-1.5 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-3 transition hover:text-ink"
        >
          <CalendarDays className="size-[18px]" />
        </button>
      </div>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} title={label} className="w-[316px] !p-3">
        <Calendar
          value={value}
          min={min}
          max={max}
          onPick={(iso) => {
            onChange(iso);
            setOpen(false);
          }}
          onClear={
            required
              ? undefined
              : () => {
                  onChange("");
                  setOpen(false);
                }
          }
        />
      </Popover>
    </>
  );
}
