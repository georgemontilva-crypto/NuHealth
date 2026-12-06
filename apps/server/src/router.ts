import { auditRouter } from "./routers/audit";
import { authRouter } from "./routers/auth";
import { clinicRouter } from "./routers/clinic";
import { dashboardRouter } from "./routers/dashboard";
import { patientsRouter } from "./routers/patients";
import { systemRouter } from "./routers/system";
import { usersRouter } from "./routers/users";
import { createCallerFactory, router } from "./trpc";

export const appRouter = router({
  system: systemRouter,
  auth: authRouter,
  clinic: clinicRouter,
  users: usersRouter,
  patients: patientsRouter,
  audit: auditRouter,
  dashboard: dashboardRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
