import { LoaderCircle, TriangleAlert } from "lucide-react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

export const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export function Button({ variant = "primary", loading, icon, children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "surface"; loading?: boolean; icon?: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || loading}
      className={cn(
        "inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full px-6 text-[16px] font-semibold transition-opacity active:opacity-70 disabled:opacity-40",
        variant === "primary" ? "bg-invert text-on-invert" : variant === "surface" ? "bg-surface text-ink" : "bg-field text-ink",
        className,
      )}
    >
      {loading ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Card({ children, className, invert }: { children: ReactNode; className?: string; invert?: boolean }) {
  return <section className={cn("rounded-card p-5", invert ? "bg-invert text-on-invert" : "bg-surface", className)}>{children}</section>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-ink-2">{label}</span>
      {children}
      {hint ? <span className="mt-1.5 block text-[13px] leading-snug text-ink-3">{hint}</span> : null}
    </label>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn("h-[52px] w-full rounded-2xl bg-field px-4 text-[16px] text-ink outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-ink", className)} />;
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2.5 rounded-2xl border border-ink px-4 py-3 text-sm font-medium">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

export function Badge({ children, solid }: { children: ReactNode; solid?: boolean }) {
  return <span className={cn("inline-flex h-7 shrink-0 items-center rounded-full px-3 text-[13px] font-medium", solid ? "bg-invert text-on-invert" : "bg-field text-ink-2")}>{children}</span>;
}

export function Empty({ title, text }: { title: string; text: string }) {
  return (
    <Card className="py-10 text-center">
      <p className="text-[17px] font-semibold">{title}</p>
      <p className="mx-auto mt-1.5 max-w-[30ch] text-sm leading-relaxed text-ink-2">{text}</p>
    </Card>
  );
}

/** Hoja que sube desde abajo, como en las apps del teléfono. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center">
      <button type="button" aria-label="Cerrar" onClick={onClose} className="animate-fade absolute inset-0 bg-black/50" />
      <div role="dialog" aria-modal="true" aria-label={title} className="animate-rise relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] bg-surface px-5 pt-5 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[20px] font-semibold tracking-[-0.02em]">{title}</h2>
          <button type="button" onClick={onClose} className="h-9 rounded-full bg-field px-4 text-sm font-medium">
            Cerrar
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const DAY = new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long" });
const SHORT_DAY = new Intl.DateTimeFormat("es", { weekday: "short", day: "numeric", month: "short" });
const TIME = new Intl.DateTimeFormat("es", { hour: "numeric", minute: "2-digit", hour12: true });
const DATE = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric" });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const fmt = {
  day: (iso: string) => capital(DAY.format(new Date(iso))),
  shortDay: (iso: string) => capital(SHORT_DAY.format(new Date(iso)).replace(/\./g, "")),
  time: (iso: string) => TIME.format(new Date(iso)).replace(/\s?([ap])\.\s?m\./i, " $1. m."),
  date: (iso: string) => DATE.format(new Date(iso)),
  /** Clave del día en la hora del teléfono, para agrupar horarios. */
  dayKey: (iso: string) => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  },
};
