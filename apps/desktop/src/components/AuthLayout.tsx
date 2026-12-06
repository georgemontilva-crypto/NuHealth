import type { ReactNode } from "react";
import { Logo } from "./Logo";

/** Marco de las pantallas sin sesión: configuración inicial, inicio de sesión y conexión. */
export default function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px] animate-rise">
        <div className="mb-8 flex justify-center">
          <Logo className="h-8" />
        </div>
        <div className="rounded-card bg-surface p-6 sm:p-9">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.035em]">{title}</h1>
          {subtitle ? <p className="mt-2 text-[15px] text-ink-2">{subtitle}</p> : null}
          <div className="mt-7">{children}</div>
        </div>
        <p className="mt-6 text-center text-[13px] text-ink-3">Funciona sin internet. Los datos se quedan en la clínica.</p>
      </div>
    </div>
  );
}
