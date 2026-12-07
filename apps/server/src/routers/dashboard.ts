import { and, asc, count, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { BUSY_APPOINTMENT_STATUSES, can } from "@nuhealth/shared";
import { appointments, auditLog, patients, users } from "../db/schema";
import { getBackupSettings, isOverdue, readBackupKey } from "../lib/backup";
import { licenseStatus } from "../lib/license";
import { authedProcedure, licenseDeps, router } from "../trpc";

const DAYS = 14;

/** Fecha local en formato AAAA-MM-DD. */
function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const dashboardRouter = router({
  summary: authedProcedure.query(async ({ ctx }) => {
    const { db, user } = ctx;
    const seePatients = can(user.role, "patients.view");
    const seeAudit = can(user.role, "audit.view");

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const since = new Date(today);
    since.setDate(since.getDate() - (DAYS - 1));

    const activePatient = eq(patients.active, true);
    const [[totalRow], [monthRow], recentRows, [usersRow]] = await Promise.all([
      db.select({ n: count() }).from(patients).where(activePatient),
      db.select({ n: count() }).from(patients).where(and(activePatient, gte(patients.createdAt, monthStart))),
      db.select({ createdAt: patients.createdAt }).from(patients).where(and(activePatient, gte(patients.createdAt, since))),
      db.select({ n: count() }).from(users).where(eq(users.active, true)),
    ]);

    const perDay = new Map<string, number>();
    for (const row of recentRows) {
      const key = dayKey(row.createdAt);
      perDay.set(key, (perDay.get(key) ?? 0) + 1);
    }
    const registrations = Array.from({ length: DAYS }, (_, i) => {
      const d = new Date(since);
      d.setDate(since.getDate() + i);
      const key = dayKey(d);
      return { date: key, count: perDay.get(key) ?? 0 };
    });

    const recentPatients = seePatients
      ? await db
          .select({
            id: patients.id,
            recordNumber: patients.recordNumber,
            firstName: patients.firstName,
            lastName: patients.lastName,
            createdAt: patients.createdAt,
          })
          .from(patients)
          .where(activePatient)
          .orderBy(desc(patients.createdAt))
          .limit(5)
      : [];

    let eventsToday: number | null = null;
    let recentActivity: { id: number; at: Date; username: string | null; action: string }[] = [];
    if (seeAudit) {
      const [eventsRow] = await db.select({ n: count() }).from(auditLog).where(gte(auditLog.at, today));
      eventsToday = eventsRow?.n ?? 0;
      recentActivity = await db
        .select({ id: auditLog.id, at: auditLog.at, username: auditLog.username, action: auditLog.action })
        .from(auditLog)
        .orderBy(desc(auditLog.id))
        .limit(6);
    }

    // Citas de hoy: cuántas hay y cuáles siguen pendientes.
    let appointmentsToday: number | null = null;
    let upcoming: { id: string; startsAt: Date; status: string; firstName: string; lastName: string; doctor: string }[] = [];
    if (can(user.role, "agenda.view")) {
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const todayBusy = and(
        gte(appointments.startsAt, today),
        lt(appointments.startsAt, tomorrow),
        inArray(appointments.status, [...BUSY_APPOINTMENT_STATUSES]),
      );
      const [todayRow] = await db.select({ n: count() }).from(appointments).where(todayBusy);
      appointmentsToday = todayRow?.n ?? 0;
      upcoming = await db
        .select({
          id: appointments.id,
          startsAt: appointments.startsAt,
          status: appointments.status,
          firstName: patients.firstName,
          lastName: patients.lastName,
          doctor: users.fullName,
        })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .innerJoin(users, eq(users.id, appointments.doctorId))
        .where(and(todayBusy, inArray(appointments.status, ["programada", "confirmada", "en_espera"])))
        .orderBy(asc(appointments.startsAt))
        .limit(5);
    }

    const backupSettings = await getBackupSettings(db);
    const backupsEnabled = readBackupKey(ctx.config.dataDir) !== null;
    const license = await licenseStatus(db, licenseDeps(ctx));

    return {
      backup: {
        enabled: backupsEnabled,
        lastAt: backupSettings.lastAt ? new Date(backupSettings.lastAt) : null,
        overdue: backupsEnabled && isOverdue(backupSettings),
      },
      license: { state: license.state, readOnly: license.readOnly, daysLeft: license.daysLeft },
      appointmentsToday,
      upcoming,
      patientsTotal: totalRow?.n ?? 0,
      patientsThisMonth: monthRow?.n ?? 0,
      activeUsers: usersRow?.n ?? 0,
      eventsToday,
      registrations,
      recentPatients,
      recentActivity,
    };
  }),
});
