CREATE TABLE "admission_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admission_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"vitals" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" serial NOT NULL,
	"patient_id" uuid NOT NULL,
	"bed_id" uuid NOT NULL,
	"doctor_id" uuid NOT NULL,
	"status" text DEFAULT 'activa' NOT NULL,
	"reason" text NOT NULL,
	"diagnosis" text DEFAULT '' NOT NULL,
	"admitted_by" uuid,
	"admitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"discharge_kind" text,
	"discharge_summary" text,
	"discharged_by" uuid,
	"discharged_at" timestamp with time zone,
	CONSTRAINT "admissions_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "beds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"area" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "charges" ADD COLUMN "admission_id" uuid;--> statement-breakpoint
ALTER TABLE "admission_notes" ADD CONSTRAINT "admission_notes_admission_id_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."admissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admission_notes" ADD CONSTRAINT "admission_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_bed_id_beds_id_fk" FOREIGN KEY ("bed_id") REFERENCES "public"."beds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_doctor_id_users_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_admitted_by_users_id_fk" FOREIGN KEY ("admitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_discharged_by_users_id_fk" FOREIGN KEY ("discharged_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admission_notes_idx" ON "admission_notes" USING btree ("admission_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "admissions_bed_uq" ON "admissions" USING btree ("bed_id") WHERE "admissions"."status" = 'activa';--> statement-breakpoint
CREATE UNIQUE INDEX "admissions_patient_uq" ON "admissions" USING btree ("patient_id") WHERE "admissions"."status" = 'activa';--> statement-breakpoint
CREATE INDEX "admissions_status_idx" ON "admissions" USING btree ("status","admitted_at");--> statement-breakpoint
CREATE INDEX "admissions_patient_idx" ON "admissions" USING btree ("patient_id","admitted_at");--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_admission_id_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."admissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION hospitalizacion_egresada_inmutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'egresada' THEN
    RAISE EXCEPTION 'Una hospitalización con egreso no se puede modificar ni borrar';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una hospitalización no se puede borrar';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER admissions_egresada_inmutable BEFORE UPDATE OR DELETE ON "admissions" FOR EACH ROW EXECUTE FUNCTION hospitalizacion_egresada_inmutable();
--> statement-breakpoint
CREATE FUNCTION nota_hospitalizacion_solo_agregar() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Las notas de hospitalización solo se pueden agregar';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER admission_notes_inmutable BEFORE UPDATE OR DELETE ON "admission_notes" FOR EACH ROW EXECUTE FUNCTION nota_hospitalizacion_solo_agregar();
