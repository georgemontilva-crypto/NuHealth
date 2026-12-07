import { HardDriveDownload, ShieldCheck, WifiOff } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Logo, LogoMark } from "./Logo";

const GLASS = "border border-white/10 bg-white/[0.07] shadow-2xl shadow-black/40 backdrop-blur-md";

/** Retraso distinto por pieza para que no floten todas a la vez. */
const delay = (seconds: number): CSSProperties => ({ animationDelay: `${seconds}s` });

/**
 * Composición decorativa del panel de marca: piezas abstractas de la interfaz
 * (un gráfico y una lista, sin datos) y tres rasgos reales del producto.
 */
function Artwork() {
  const bars = [34, 52, 40, 100, 48, 72, 58, 84];
  return (
    <div className="relative mx-auto aspect-[5/4] w-full max-w-[460px]" aria-hidden>
      {/* Gráfico */}
      <div className={`absolute left-0 top-[12%] w-[60%] animate-float rounded-[28px] p-5 ${GLASS}`} style={delay(0)}>
        <div className="mb-5 flex items-center justify-between">
          <span className="h-2.5 w-20 rounded-full bg-white/35" />
          <span className="size-7 rounded-full bg-white/10" />
        </div>
        <div className="flex h-24 items-end gap-2">
          {bars.map((height, i) => (
            <span
              key={i}
              className={`flex-1 rounded-full ${i === 3 ? "bg-white" : "bg-white/25"}`}
              style={{ height: `${height}%` }}
            />
          ))}
        </div>
      </div>

      {/* Lista */}
      <div className={`absolute right-0 top-[46%] w-[54%] animate-float rounded-[28px] p-4 ${GLASS}`} style={delay(1.6)}>
        {[72, 56, 64].map((width, i) => (
          <div key={i} className="flex items-center gap-3 py-2">
            <span className={`size-9 shrink-0 rounded-full ${i === 0 ? "bg-white" : "bg-white/15"}`} />
            <span className="flex-1 space-y-1.5">
              <span className="block h-2.5 rounded-full bg-white/40" style={{ width: `${width}%` }} />
              <span className="block h-2 rounded-full bg-white/15" style={{ width: `${width - 28}%` }} />
            </span>
          </div>
        ))}
      </div>

      {/* Rasgos del producto */}
      <span
        className="absolute right-[6%] top-[2%] inline-flex h-11 animate-float items-center gap-2 rounded-full bg-white px-4 text-sm font-medium text-black shadow-2xl shadow-black/40"
        style={delay(0.8)}
      >
        <WifiOff className="size-4" strokeWidth={2} />
        Funciona sin internet
      </span>
      <span
        className={`absolute left-[2%] top-[70%] inline-flex h-11 animate-float items-center gap-2 rounded-full px-4 text-sm font-medium text-white ${GLASS}`}
        style={delay(2.4)}
      >
        <HardDriveDownload className="size-4" strokeWidth={2} />
        Respaldos cifrados
      </span>
      <span
        className={`absolute left-[8%] top-[86%] inline-flex h-11 animate-float items-center gap-2 rounded-full px-4 text-sm font-medium text-white ${GLASS}`}
        style={delay(3.2)}
      >
        <ShieldCheck className="size-4" strokeWidth={2} />
        Auditoría inmutable
      </span>
    </div>
  );
}

/**
 * Marco de las pantallas sin sesión: configuración inicial, inicio de sesión y conexión.
 * En pantallas grandes se divide en dos mitades (marca a la izquierda, formulario a la derecha);
 * en teléfonos y tabletas queda solo el formulario con el logo arriba.
 */
export default function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-full bg-surface lg:grid lg:grid-cols-2">
      {/* Mitad de marca: siempre oscura, en modo claro y en modo oscuro. */}
      <aside className="sticky top-0 hidden h-dvh p-3 lg:block">
        <div className="relative flex h-full flex-col overflow-hidden rounded-[36px] bg-[#0b0b0c] p-10 text-white xl:p-14 dark:bg-black dark:ring-1 dark:ring-white/10">
          <LogoMark className="pointer-events-none absolute -bottom-[12%] -right-[18%] h-[78%] text-white opacity-[0.05]" />
          <div
            className="pointer-events-none absolute inset-0"
            style={{ background: "radial-gradient(120% 80% at 20% 0%, rgba(255,255,255,0.09), transparent 60%)" }}
          />

          <Logo className="relative h-8" />

          <div className="relative flex flex-1 items-center py-8">
            <Artwork />
          </div>

          <div className="relative">
            <h2 className="max-w-[15ch] text-[40px] font-semibold leading-[1.04] tracking-[-0.04em] xl:text-[52px]">
              Tu clínica, completa y bajo tu control.
            </h2>
            <p className="mt-4 max-w-md text-[17px] leading-relaxed text-white/60">
              Pacientes, usuarios y auditoría en un sistema que guarda los datos en tu propia clínica.
            </p>
          </div>
        </div>
      </aside>

      {/* Mitad del formulario */}
      <main className="flex min-h-dvh flex-col items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[420px] animate-rise">
          <div className="mb-10 lg:hidden">
            <Logo className="h-8" />
          </div>
          <h1 className="text-[32px] font-semibold leading-[1.1] tracking-[-0.035em] sm:text-[36px]">{title}</h1>
          {subtitle ? <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{subtitle}</p> : null}
          <div className="mt-8">{children}</div>
        </div>
      </main>
    </div>
  );
}
