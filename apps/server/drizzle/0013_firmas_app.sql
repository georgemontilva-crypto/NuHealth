CREATE TABLE "portal_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"patient_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"certificate_id" uuid,
	"charge_id" uuid,
	"hash" text NOT NULL,
	"status" text DEFAULT 'pendiente' NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	"signer_name" text,
	"signature" text,
	"decline_reason" text,
	"cancelled_by" uuid
);
--> statement-breakpoint
ALTER TABLE "portal_approvals" ADD CONSTRAINT "portal_approvals_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_approvals" ADD CONSTRAINT "portal_approvals_certificate_id_certificates_id_fk" FOREIGN KEY ("certificate_id") REFERENCES "public"."certificates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_approvals" ADD CONSTRAINT "portal_approvals_charge_id_charges_id_fk" FOREIGN KEY ("charge_id") REFERENCES "public"."charges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_approvals" ADD CONSTRAINT "portal_approvals_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_approvals" ADD CONSTRAINT "portal_approvals_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_approvals_patient_idx" ON "portal_approvals" USING btree ("patient_id","requested_at");--> statement-breakpoint
CREATE INDEX "portal_approvals_certificate_idx" ON "portal_approvals" USING btree ("certificate_id");--> statement-breakpoint
CREATE INDEX "portal_approvals_charge_idx" ON "portal_approvals" USING btree ("charge_id");--> statement-breakpoint
CREATE FUNCTION aprobacion_respondida_inmutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Las firmas y aprobaciones no se pueden borrar';
  END IF;
  IF OLD.status <> 'pendiente' THEN
    RAISE EXCEPTION 'Una firma o aprobación ya respondida no se puede modificar';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER portal_approvals_inmutable BEFORE UPDATE OR DELETE ON "portal_approvals" FOR EACH ROW EXECUTE FUNCTION aprobacion_respondida_inmutable();
