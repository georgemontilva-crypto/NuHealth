import { useQuery } from "@tanstack/react-query";
import { HashRouter, Navigate, Route, Routes } from "react-router";
import { LogoMark } from "./components/Logo";
import Shell from "./components/Shell";
import { useToken, useTRPC } from "./lib/api";
import { SessionProvider, useCan } from "./lib/session";
import Admission from "./pages/Admission";
import Agenda from "./pages/Agenda";
import Audit from "./pages/Audit";
import Billing from "./pages/Billing";
import Connect from "./pages/Connect";
import Consultation from "./pages/Consultation";
import Dashboard from "./pages/Dashboard";
import Inpatient from "./pages/Inpatient";
import Lab from "./pages/Lab";
import Pharmacy from "./pages/Pharmacy";
import Reports from "./pages/Reports";
import Login from "./pages/Login";
import PatientDetail from "./pages/PatientDetail";
import Patients from "./pages/Patients";
import Settings from "./pages/Settings";
import Setup from "./pages/Setup";
import Users from "./pages/Users";

function Splash() {
  return (
    <div className="grid h-full place-items-center">
      <LogoMark className="h-14 animate-pulse" />
    </div>
  );
}

/** Rutas disponibles según los permisos del rol. */
function AppRoutes() {
  const can = useCan();
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Dashboard />} />
        {can("patients.view") ? (
          <>
            <Route path="pacientes" element={<Patients />} />
            <Route path="pacientes/:id" element={<PatientDetail />} />
          </>
        ) : null}
        {can("agenda.view") ? <Route path="agenda" element={<Agenda />} /> : null}
        {can("records.view") ? <Route path="consultas/:id" element={<Consultation />} /> : null}
        {can("billing.view") ? <Route path="caja" element={<Billing />} /> : null}
        {can("lab.view") ? <Route path="laboratorio" element={<Lab />} /> : null}
        {can("pharmacy.view") ? <Route path="farmacia" element={<Pharmacy />} /> : null}
        {can("inpatient.view") ? (
          <>
            <Route path="hospitalizacion" element={<Inpatient />} />
            <Route path="hospitalizacion/:id" element={<Admission />} />
          </>
        ) : null}
        {can("reports.view") ? <Route path="reportes" element={<Reports />} /> : null}
        {can("users.manage") ? <Route path="usuarios" element={<Users />} /> : null}
        {can("audit.view") ? <Route path="auditoria" element={<Audit />} /> : null}
        <Route path="ajustes" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

function Authenticated() {
  const trpc = useTRPC();
  const me = useQuery(trpc.auth.me.queryOptions());
  if (me.isPending) return <Splash />;
  // Si la sesión no es válida, el manejador global ya borró el token y se vuelve al inicio de sesión.
  if (me.isError) return <Connect onRetry={() => me.refetch()} />;
  return (
    <SessionProvider value={me.data}>
      <HashRouter>
        <AppRoutes />
      </HashRouter>
    </SessionProvider>
  );
}

export default function App() {
  const trpc = useTRPC();
  const token = useToken();
  const status = useQuery(trpc.system.status.queryOptions());

  if (status.isPending) return <Splash />;
  if (status.isError) return <Connect onRetry={() => status.refetch()} />;
  if (!status.data.initialized) return <Setup />;
  if (!token) return <Login clinicName={status.data.clinicName} />;
  return <Authenticated />;
}
