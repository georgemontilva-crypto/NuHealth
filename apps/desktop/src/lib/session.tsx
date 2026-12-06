import { createContext, useContext } from "react";
import type { Permission } from "@nuhealth/shared";
import type { Outputs } from "./api";

export type Me = Outputs["auth"]["me"];

const SessionContext = createContext<Me | null>(null);

export const SessionProvider = SessionContext.Provider;

/** Usuario de la sesión actual. Solo se usa dentro de las pantallas que requieren sesión. */
export function useSession(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error("useSession se usó fuera de una sesión activa.");
  return me;
}

/** Devuelve una función para preguntar si el rol actual tiene un permiso. */
export function useCan(): (permission: Permission) => boolean {
  const me = useSession();
  return (permission) => me.permissions.includes(permission);
}
