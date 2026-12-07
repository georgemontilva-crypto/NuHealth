import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "./ui";

/** En teléfonos los desplegables se abren como una hoja desde abajo, más cómoda para el pulgar. */
const isPhone = () => window.matchMedia("(max-width: 639px)").matches;

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** Elemento junto al que se abre. */
  anchor: RefObject<HTMLElement | null>;
  children: ReactNode;
  /** El panel toma el ancho del elemento ancla (desplegables). */
  matchWidth?: boolean;
  /** Título de la hoja en teléfonos. */
  title?: string;
  className?: string;
}

/**
 * Panel flotante con el estilo de NuHealth. Se dibuja fuera del árbol (portal) para que
 * ninguna ventana con desplazamiento lo recorte, y se recoloca al desplazar o cambiar el tamaño.
 */
export function Popover({ open, onClose, anchor, children, matchWidth, title, className }: PopoverProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  const phone = open && isPhone();

  const place = useCallback(() => {
    const a = anchor.current;
    const p = panel.current;
    if (!a || !p) return;
    const rect = a.getBoundingClientRect();
    const width = matchWidth ? rect.width : p.offsetWidth;
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < Math.min(p.scrollHeight, 280) && above > below;
    const maxHeight = Math.max(140, up ? above : below);
    const height = Math.min(p.scrollHeight, maxHeight);
    setStyle({
      position: "fixed",
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 8 - width)),
      top: up ? rect.top - 6 - height : rect.bottom + 6,
      width: matchWidth ? rect.width : undefined,
      maxHeight,
    });
  }, [anchor, matchWidth]);

  useLayoutEffect(() => {
    if (!open || phone) return;
    place();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && panel.current?.contains(e.target)) return;
      place();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, phone, place, children]);

  useEffect(() => {
    if (!open) return;
    // "pointerdown" y no "mousedown": en iPhone un toque sobre una zona sin acción no genera eventos de ratón.
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panel.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose();
    };
    // Escape cierra solo este panel, no la ventana que tenga debajo.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose, anchor]);

  if (!open) return null;

  if (phone) {
    return createPortal(
      <div
        className="fixed inset-0 z-[70] flex animate-fade cursor-pointer items-end bg-black/45 backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={panel}
          className={cn(
            "max-h-[75dvh] w-full animate-rise cursor-auto overflow-y-auto overscroll-contain rounded-t-card bg-surface p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
            className,
            "!w-full",
          )}
        >
          <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-line" aria-hidden />
          {title ? <p className="px-3 pb-2 pt-1 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-3">{title}</p> : null}
          {children}
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={panel}
      style={style}
      className={cn(
        "z-[70] animate-fade overflow-y-auto overscroll-contain rounded-2xl bg-surface p-1.5 shadow-[0_16px_48px_rgba(0,0,0,0.18)] ring-1 ring-line dark:bg-field",
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}
