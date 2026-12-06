import { useMutation } from "@tanstack/react-query";
import { LayoutGrid, LogOut, Moon, Search, Settings, ShieldCheck, Sun, UserCog, UsersRound, type LucideIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { ROLE_LABELS, type Permission } from "@nuhealth/shared";
import { endSession, useTRPC } from "../lib/api";
import { initials } from "../lib/format";
import { useCan, useSession } from "../lib/session";
import { setTheme, useTheme } from "../lib/theme";
import { LogoMark } from "./Logo";
import { Avatar, IconButton, cn } from "./ui";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  permission?: Permission;
  end?: boolean;
}

const NAV: NavItem[] = [
  { to: "/", label: "Inicio", icon: LayoutGrid, end: true },
  { to: "/pacientes", label: "Pacientes", icon: UsersRound, permission: "patients.view" },
  { to: "/usuarios", label: "Usuarios", icon: UserCog, permission: "users.manage" },
  { to: "/auditoria", label: "Auditoría", icon: ShieldCheck, permission: "audit.view" },
  { to: "/ajustes", label: "Ajustes", icon: Settings },
];

export default function Shell() {
  const trpc = useTRPC();
  const me = useSession();
  const can = useCan();
  const navigate = useNavigate();
  const { dark } = useTheme();
  const [search, setSearch] = useState("");

  const items = NAV.filter((item) => !item.permission || can(item.permission));
  const canSearch = can("patients.view");

  const logout = useMutation(trpc.auth.logout.mutationOptions({ onSettled: endSession }));

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    navigate(`/pacientes?q=${encodeURIComponent(search.trim())}`);
    setSearch("");
  };

  return (
    <div className="min-h-full">
      {/* Barra lateral (pantallas grandes) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[92px] flex-col items-center py-7 lg:flex">
        <NavLink to="/" aria-label="NuHealth, ir al inicio" className="mb-8 rounded-2xl p-1">
          <LogoMark className="h-9" />
        </NavLink>
        <nav aria-label="Principal" className="flex flex-1 flex-col items-center gap-3">
          {items.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              aria-label={label}
              title={label}
              className={({ isActive }) =>
                cn(
                  "grid size-12 place-items-center rounded-full transition duration-150 active:scale-95",
                  isActive ? "bg-invert text-on-invert" : "bg-surface text-ink-2 hover:text-ink",
                )
              }
            >
              <Icon className="size-5" strokeWidth={1.9} />
            </NavLink>
          ))}
        </nav>
        <IconButton label="Cerrar sesión" surface onClick={() => logout.mutate()} className="size-12">
          <LogOut className="size-5" strokeWidth={1.9} />
        </IconButton>
      </aside>

      <div className="lg:pl-[92px]">
        <div className="mx-auto max-w-[1440px] px-4 pb-28 pt-4 sm:px-6 lg:px-8 lg:pb-10 lg:pt-7">
          {/* Barra superior */}
          <header className="mb-7 flex items-center gap-3">
            <NavLink to="/" aria-label="NuHealth, ir al inicio" className="lg:hidden">
              <LogoMark className="h-9" />
            </NavLink>
            {canSearch ? (
              <form onSubmit={onSearch} role="search" className="relative min-w-0 flex-1 lg:max-w-xl">
                <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar paciente"
                  aria-label="Buscar paciente"
                  className="h-12 w-full rounded-full bg-surface pl-11 pr-5 text-[15px] outline-none ring-1 ring-transparent transition placeholder:text-ink-3 focus:ring-ink"
                />
              </form>
            ) : (
              <div className="flex-1" />
            )}
            <div className="ml-auto flex items-center gap-2">
              <IconButton
                label={dark ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
                surface
                onClick={() => setTheme(dark ? "light" : "dark")}
                className="size-12"
              >
                {dark ? <Sun className="size-5" strokeWidth={1.9} /> : <Moon className="size-5" strokeWidth={1.9} />}
              </IconButton>
              <NavLink
                to="/ajustes"
                className="flex items-center gap-3 rounded-full bg-surface p-1 transition hover:opacity-90 sm:pr-5"
                aria-label={`${me.fullName}, ${ROLE_LABELS[me.role]}. Abrir ajustes`}
              >
                <Avatar text={initials(me.fullName)} size="sm" solid />
                <span className="hidden min-w-0 leading-tight sm:block">
                  <span className="block max-w-40 truncate text-[13px] font-semibold">{me.fullName}</span>
                  <span className="block text-xs text-ink-3">{ROLE_LABELS[me.role]}</span>
                </span>
              </NavLink>
            </div>
          </header>

          <main className="animate-rise">
            <Outlet />
          </main>
        </div>
      </div>

      {/* Barra inferior (teléfonos y tabletas) */}
      <nav
        aria-label="Principal"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
      >
        <div className="mx-auto flex max-w-xl items-stretch justify-around px-2">
          {items.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex min-w-0 flex-1 flex-col items-center gap-1 py-2.5 text-[11px] font-medium transition",
                  isActive ? "text-ink" : "text-ink-3",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span className={cn("grid h-8 w-14 place-items-center rounded-full transition", isActive && "bg-invert text-on-invert")}>
                    <Icon className="size-5" strokeWidth={1.9} />
                  </span>
                  <span className="max-w-full truncate">{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
