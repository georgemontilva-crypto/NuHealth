/** Cliente del servicio de la app. La sesión se guarda en el teléfono hasta que el paciente sale. */
const TOKEN_KEY = "miclinica.sesion";
/** Dirección del servicio. En la web es la misma página; en la app instalada se fija al compilar. */
export const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/+$/, "");

export interface Clinic {
  name: string;
  phone: string;
  address: string;
  emergencyPhone: string;
  ambulance?: boolean;
  plans?: boolean;
}
export interface Plan {
  id: string;
  name: string;
  description: string;
  price: string;
  benefits: { name: string; detail: string; afterMonths: number; notes: string }[];
}
export interface Membership {
  planId: string;
  planName: string;
  status: "solicitada" | "activa" | "vencida";
  monthsPaid: number;
  paidThrough: string | null;
  benefits: { name: string; detail: string; afterMonths: number; notes: string; unlocked: boolean }[];
}
export interface Slot {
  doctorId: string;
  startsAt: string;
  minutes: number;
}
export interface Appointment {
  id: string;
  startsAt: string;
  minutes: number;
  doctorName: string;
  status: string;
  modality: "presencial" | "virtual";
  reason: string;
}
export interface LabOrder {
  id: string;
  number: number;
  resultedAt: string;
  notes: string;
  items: { name: string; result: string; unit: string; reference: string; flag: string | null }[];
}
export interface Approval {
  id: string;
  kind: "consentimiento" | "cobro";
  number: number;
  title: string;
  body: string;
  by: string;
  requestedAt: string;
  hash: string;
  status: "pendiente" | "aprobado" | "rechazado";
  respondedAt: string | null;
  charge: null | { total: string; paid: string; balance: string; items: { description: string; quantity: number; total: string }[] };
}
export interface PatientRequest {
  id: string;
  type: "appointment.request" | "appointment.confirm" | "appointment.cancel" | "approval.accept" | "approval.decline" | "ambulance.request" | "plan.request";
  payload: Record<string, unknown>;
  createdAt: string;
  status: "pendiente" | "aceptada" | "rechazada";
  message: string;
}
export interface Me {
  clinic: Clinic;
  plans?: Plan[];
  syncedAt: string | null;
  patient: null | { patientId: string; firstName: string; lastName: string; document: string; recordNumber: number; checkinSecret: string; appointments: Appointment[]; labOrders: LabOrder[]; approvals?: Approval[]; membership?: Membership | null; emergencies?: { id: string; requestedAt: string; receivedAt: string; attendedAt: string | null }[] };
  booking: { enabled: boolean; allowVirtual: boolean; doctors: { id: string; name: string; specialty: string }[]; slots: Slot[] };
  requests: PatientRequest[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const session = {
  get: (): string | null => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (token: string | null) => {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Sin almacenamiento (modo privado): la sesión dura lo que dure la pestaña.
    }
  },
};

async function call<T>(path: string, body?: unknown, token?: string | null): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError("Sin conexión. Revisa tu internet e intenta de nuevo.", 0);
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new ApiError(data.error ?? "Algo falló. Intenta de nuevo.", response.status);
  return data as T;
}

export const api = {
  login: (document: string, password: string) => call<{ token: string }>("/api/login", { document, password }),
  config: () => call<{ emailAccess: boolean }>("/api/config"),
  emailCode: (document: string) => call<{ ok: true }>("/api/email-code", { document }),
  emailActivate: (document: string, code: string, password: string) => call<{ token: string }>("/api/email-activate", { document, code, password }),
  activate: (document: string, code: string, password: string) => call<{ token: string }>("/api/activate", { document, code, password }),
  logout: (token: string) => call<{ ok: true }>("/api/logout", {}, token),
  me: (token: string) => call<Me>("/api/me", undefined, token),
  action: (token: string, type: PatientRequest["type"], payload: Record<string, unknown>) => call<{ id: string }>("/api/actions", { type, payload }, token),
  password: (token: string, current: string, next: string) => call<{ ok: true }>("/api/password", { current, next }, token),
};
