import { agendaRouter } from "./routers/agenda";
import { auditRouter } from "./routers/audit";
import { authRouter } from "./routers/auth";
import { backupsRouter } from "./routers/backups";
import { billingRouter } from "./routers/billing";
import { cie10Router } from "./routers/cie10";
import { clinicRouter } from "./routers/clinic";
import { consultationsRouter } from "./routers/consultations";
import { inpatientRouter } from "./routers/inpatient";
import { labRouter } from "./routers/lab";
import { pharmacyRouter } from "./routers/pharmacy";
import { dashboardRouter } from "./routers/dashboard";
import { certificatesRouter, documentsRouter } from "./routers/documents";
import { licenseRouter } from "./routers/license";
import { patientsRouter } from "./routers/patients";
import { plansRouter } from "./routers/plans";
import { portalRouter } from "./routers/portal";
import { reportsRouter } from "./routers/reports";
import { systemRouter } from "./routers/system";
import { twoFactorRouter } from "./routers/twoFactor";
import { usersRouter } from "./routers/users";
import { createCallerFactory, router } from "./trpc";

export const appRouter = router({
  system: systemRouter,
  auth: authRouter,
  twoFactor: twoFactorRouter,
  clinic: clinicRouter,
  users: usersRouter,
  patients: patientsRouter,
  agenda: agendaRouter,
  consultations: consultationsRouter,
  cie10: cie10Router,
  billing: billingRouter,
  lab: labRouter,
  pharmacy: pharmacyRouter,
  inpatient: inpatientRouter,
  documents: documentsRouter,
  certificates: certificatesRouter,
  reports: reportsRouter,
  portal: portalRouter,
  plans: plansRouter,
  audit: auditRouter,
  dashboard: dashboardRouter,
  backups: backupsRouter,
  license: licenseRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
