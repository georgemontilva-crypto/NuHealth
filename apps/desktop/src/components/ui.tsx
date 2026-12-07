import { LoaderCircle, TriangleAlert, X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
  createContext,
  useContext,
  useEffect,
  useId,
} from "react";
import { createPortal } from "react-dom";

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/* ───────────── Botones ───────────── */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** `secondary` va dentro de tarjetas; `surface` va sobre el fondo de la página. */
  variant?: "primary" | "secondary" | "surface" | "ghost";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: ReactNode;
  /** En fondos invertidos (tarjetas negras) el botón principal cambia a claro. */
  onInvert?: boolean;
};

const BUTTON_SIZE = {
  sm: "h-9 px-4 text-[13px]",
  md: "h-11 px-5 text-[15px]",
  lg: "h-13 px-7 text-base",
};

export function Button({
  variant = "primary",
  size = "md",
  loading,
  icon,
  onInvert,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const variants = {
    primary: onInvert ? "bg-on-invert text-invert hover:opacity-90" : "bg-invert text-on-invert hover:opacity-85",
    secondary: "bg-field text-ink hover:bg-line",
    surface: "bg-surface text-ink hover:opacity-80",
    ghost: "text-ink hover:bg-field",
  };
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-full font-medium tracking-[-0.01em] transition duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40",
        BUTTON_SIZE[size],
        variants[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; surface?: boolean };

/** Botón circular con solo un ícono. `label` es el texto para lectores de pantalla. */
export function IconButton({ label, active, surface, className, children, type = "button", ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        "grid size-11 shrink-0 place-items-center rounded-full transition duration-150 active:scale-95",
        active
          ? "bg-invert text-on-invert"
          : cn(surface ? "bg-surface" : "bg-field", "text-ink-2 hover:text-ink"),
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ───────────── Superficies ───────────── */

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <section className={cn("rounded-card bg-surface p-5 sm:p-6", className)}>{children}</section>;
}

export function CardTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-4 flex items-center justify-between gap-3">
      <h2 className="text-[17px] font-semibold tracking-[-0.02em]">{children}</h2>
      {action}
    </header>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[32px] font-semibold leading-[1.1] tracking-[-0.035em] sm:text-[40px]">{title}</h1>
        {subtitle ? <p className="mt-2 text-[15px] text-ink-2">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Badge({ children, solid, className }: { children: ReactNode; solid?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium",
        solid ? "bg-invert text-on-invert" : "bg-field text-ink-2",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Avatar({ text, size = "md", solid }: { text: string; size?: "sm" | "md" | "lg" | "xl"; solid?: boolean }) {
  const sizes = { sm: "size-9 text-xs", md: "size-11 text-sm", lg: "size-14 text-base", xl: "size-20 text-2xl" };
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full font-semibold tracking-tight",
        sizes[size],
        solid ? "bg-invert text-on-invert" : "bg-field text-ink",
      )}
    >
      {text}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn("size-5 animate-spin text-ink-3", className)} aria-label="Cargando" />;
}

export function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-4 py-12 text-center">
      <span className="mb-4 grid size-14 place-items-center rounded-full bg-field text-ink-2">{icon}</span>
      <p className="text-[17px] font-semibold tracking-[-0.02em]">{title}</p>
      {text ? <p className="mt-1 max-w-sm text-sm text-ink-2">{text}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

/** Aviso de error o advertencia dentro de un formulario. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2.5 rounded-2xl border border-ink px-4 py-3 text-sm font-medium">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/* ───────────── Formularios ───────────── */

/** Aspecto común de todos los campos de formulario. */
export const CONTROL =
  "w-full rounded-2xl bg-field px-4 text-[15px] text-ink outline-none ring-1 ring-transparent transition placeholder:text-ink-3 focus:bg-surface focus:ring-ink disabled:opacity-60";

/** Identificador que une la etiqueta de un `Field` con su campo de texto. */
const FieldContext = createContext<string | undefined>(undefined);

export function Input({ className, id, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  const fieldId = useContext(FieldContext);
  return <input id={id ?? fieldId} className={cn(CONTROL, "h-12", className)} {...rest} />;
}

export function Textarea({ className, rows = 3, id, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const fieldId = useContext(FieldContext);
  return <textarea id={id ?? fieldId} rows={rows} className={cn(CONTROL, "resize-y py-3 leading-relaxed", className)} {...rest} />;
}

export function Field({
  label,
  error,
  hint,
  className,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  // La etiqueta NO envuelve al campo. Si lo envolviera, Safari (y todo navegador en iPhone) reenvía
  // cada toque al primer botón de adentro: al elegir un paciente pulsaba solo "Cambiar de paciente"
  // y lo quitaba, y al abrir el calendario sacaba el teclado.
  return (
    <div className={cn("block", className)}>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium text-ink-2">
        {label}
      </label>
      <FieldContext.Provider value={id}>{children}</FieldContext.Provider>
      {error ? (
        <span role="alert" data-field-error className="mt-1.5 flex items-center gap-1.5 text-[13px] font-medium text-ink">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          {error}
        </span>
      ) : hint ? (
        <span className="mt-1.5 block text-[13px] text-ink-3">{hint}</span>
      ) : null}
    </div>
  );
}

/** Interruptor estilo iOS. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-7 w-12 shrink-0 rounded-full transition duration-200 disabled:opacity-40",
        checked ? "bg-invert" : "bg-line",
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 top-0.5 size-6 rounded-full shadow-sm transition duration-200",
          checked ? "translate-x-5 bg-on-invert" : "bg-surface",
        )}
      />
    </button>
  );
}

/** Control segmentado: una opción activa entre varias. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: ReactNode }[];
}) {
  return (
    <div role="radiogroup" className="inline-flex w-full rounded-full bg-field p-1 sm:w-auto">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "inline-flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-[13px] font-medium transition sm:flex-none sm:gap-2 sm:px-4",
            value === option.value ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink",
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ───────────── Ventana modal ───────────── */

/**
 * En pantallas pequeñas sube desde abajo como una hoja; en pantallas grandes se centra.
 * Se cierra con Escape o al tocar fuera.
 */
export function Modal({
  title,
  subtitle,
  onClose,
  children,
  size = "md",
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  size?: "sm" | "md";
}) {
  const titleId = useId();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          "flex max-h-[92dvh] w-full animate-rise flex-col rounded-t-card bg-surface sm:rounded-card",
          size === "sm" ? "sm:max-w-md" : "sm:max-w-2xl",
        )}
      >
        <header className="flex items-start justify-between gap-4 px-5 pb-2 pt-5 sm:px-7 sm:pt-7">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[22px] font-semibold tracking-[-0.03em]">
              {title}
            </h2>
            {subtitle ? <p className="mt-1 text-sm text-ink-2">{subtitle}</p> : null}
          </div>
          <IconButton label="Cerrar" onClick={onClose} className="-mr-1 -mt-1">
            <X className="size-5" />
          </IconButton>
        </header>
        <div className="overflow-y-auto overscroll-contain px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 sm:px-7 sm:pb-7">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** En pantallas táctiles no se enfoca el primer campo al abrir: evita que el teclado tape el formulario. */
export const autoFocusOnDesktop = typeof window !== "undefined" && !window.matchMedia("(pointer: coarse)").matches;

/** Lleva la vista y el foco al primer campo con error de un formulario. */
export function focusFirstError(form: HTMLElement | null) {
  const error = form?.querySelector("[data-field-error]");
  const field = error?.parentElement;
  field?.scrollIntoView({ block: "center", behavior: "smooth" });
  field?.querySelector<HTMLElement>("input, textarea, button")?.focus({ preventScroll: true });
}
