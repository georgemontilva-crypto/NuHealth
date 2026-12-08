CREATE TABLE "medication_administrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"admission_id" uuid NOT NULL,
	"status" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"given_by" uuid NOT NULL,
	"given_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "medication_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admission_id" uuid NOT NULL,
	"drug" text NOT NULL,
	"dose" text NOT NULL,
	"route" text NOT NULL,
	"every_hours" integer,
	"instructions" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'activa' NOT NULL,
	"ordered_by" uuid NOT NULL,
	"ordered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_by" uuid,
	"stopped_at" timestamp with time zone,
	"stop_reason" text
);
--> statement-breakpoint
ALTER TABLE "medication_administrations" ADD CONSTRAINT "medication_administrations_order_id_medication_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."medication_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medication_administrations" ADD CONSTRAINT "medication_administrations_admission_id_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."admissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medication_administrations" ADD CONSTRAINT "medication_administrations_given_by_users_id_fk" FOREIGN KEY ("given_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_admission_id_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."admissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_ordered_by_users_id_fk" FOREIGN KEY ("ordered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medication_orders" ADD CONSTRAINT "medication_orders_stopped_by_users_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "medication_administrations_idx" ON "medication_administrations" USING btree ("admission_id","given_at");--> statement-breakpoint
CREATE INDEX "medication_administrations_order_idx" ON "medication_administrations" USING btree ("order_id","given_at");--> statement-breakpoint
CREATE INDEX "medication_orders_idx" ON "medication_orders" USING btree ("admission_id","ordered_at");--> statement-breakpoint
CREATE FUNCTION indicacion_solo_suspender() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un medicamento indicado no se puede borrar: se suspende';
  END IF;
  IF OLD.status = 'suspendida' THEN
    RAISE EXCEPTION 'Un medicamento suspendido no se puede modificar';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'stopped_by' - 'stopped_at' - 'stop_reason') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'stopped_by' - 'stopped_at' - 'stop_reason') THEN
    RAISE EXCEPTION 'Un medicamento indicado no se puede modificar: se suspende y se indica de nuevo';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER medication_orders_inmutable BEFORE UPDATE OR DELETE ON "medication_orders" FOR EACH ROW EXECUTE FUNCTION indicacion_solo_suspender();
--> statement-breakpoint
CREATE FUNCTION administracion_solo_agregar() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'El registro de administración de medicamentos solo se puede agregar';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER medication_administrations_inmutable BEFORE UPDATE OR DELETE ON "medication_administrations" FOR EACH ROW EXECUTE FUNCTION administracion_solo_agregar();
