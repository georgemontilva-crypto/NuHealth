CREATE TABLE "emergency_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"patient_id" uuid NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"accuracy" double precision,
	"address" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attended_by" uuid,
	"attended_at" timestamp with time zone,
	"outcome" text
);
--> statement-breakpoint
ALTER TABLE "emergency_requests" ADD CONSTRAINT "emergency_requests_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_requests" ADD CONSTRAINT "emergency_requests_attended_by_users_id_fk" FOREIGN KEY ("attended_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "emergency_requests_open_idx" ON "emergency_requests" USING btree ("attended_at");--> statement-breakpoint
CREATE INDEX "emergency_requests_patient_idx" ON "emergency_requests" USING btree ("patient_id","received_at");--> statement-breakpoint
CREATE FUNCTION emergencia_inmutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Las solicitudes de ambulancia no se pueden borrar';
  END IF;
  IF OLD.attended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Una solicitud de ambulancia ya atendida no se puede modificar';
  END IF;
  IF (to_jsonb(NEW) - 'attended_by' - 'attended_at' - 'outcome') IS DISTINCT FROM (to_jsonb(OLD) - 'attended_by' - 'attended_at' - 'outcome') THEN
    RAISE EXCEPTION 'Los datos de una solicitud de ambulancia no se pueden modificar';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER emergency_requests_inmutable BEFORE UPDATE OR DELETE ON "emergency_requests" FOR EACH ROW EXECUTE FUNCTION emergencia_inmutable();
