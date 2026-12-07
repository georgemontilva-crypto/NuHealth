CREATE TABLE "consultation_addenda" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consultation_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consultations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"patient_id" uuid NOT NULL,
	"doctor_id" uuid NOT NULL,
	"appointment_id" uuid,
	"status" text DEFAULT 'borrador' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"illness" text DEFAULT '' NOT NULL,
	"exam" text DEFAULT '' NOT NULL,
	"vitals" jsonb NOT NULL,
	"diagnoses" jsonb NOT NULL,
	"plan" text DEFAULT '' NOT NULL,
	"prescription" jsonb NOT NULL,
	"indications" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "professional_id" text;--> statement-breakpoint
ALTER TABLE "consultation_addenda" ADD CONSTRAINT "consultation_addenda_consultation_id_consultations_id_fk" FOREIGN KEY ("consultation_id") REFERENCES "public"."consultations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_addenda" ADD CONSTRAINT "consultation_addenda_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_doctor_id_users_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consultation_addenda_idx" ON "consultation_addenda" USING btree ("consultation_id","created_at");--> statement-breakpoint
CREATE INDEX "consultations_patient_idx" ON "consultations" USING btree ("patient_id","started_at");--> statement-breakpoint
CREATE INDEX "consultations_doctor_idx" ON "consultations" USING btree ("doctor_id","started_at");--> statement-breakpoint
CREATE FUNCTION consulta_firmada_inmutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'firmada' THEN
    RAISE EXCEPTION 'Una consulta firmada no se puede modificar ni borrar';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER consultations_firmada_inmutable BEFORE UPDATE OR DELETE ON "consultations" FOR EACH ROW EXECUTE FUNCTION consulta_firmada_inmutable();
--> statement-breakpoint
CREATE FUNCTION nota_adicional_solo_agregar() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Las notas adicionales de una consulta solo se pueden agregar';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER consultation_addenda_inmutable BEFORE UPDATE OR DELETE ON "consultation_addenda" FOR EACH ROW EXECUTE FUNCTION nota_adicional_solo_agregar();
