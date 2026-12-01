-- Comisión = porcentaje + una parte fija en pesos. Cada pago y cada cobro con datáfono guarda la parte fija con la que se cobró.
ALTER TABLE "kushki_payments" ADD COLUMN "comision_fija" DECIMAL(18,2) NOT NULL DEFAULT 0;
ALTER TABLE "cobros_datafono" ADD COLUMN "comision_fija" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Tarifa vigente para todos los medios de pago: 3,5% + $450 (recargas PSE/tarjeta, cobros por QR Bre-B y datáfonos)
INSERT INTO "configs" ("id", "clave", "valor", "updated_at") VALUES
  (gen_random_uuid()::text, 'comision_pct', '3.5', now()),
  (gen_random_uuid()::text, 'comision_breb_pct', '3.5', now()),
  (gen_random_uuid()::text, 'comision_datafono_pct', '3.5', now()),
  (gen_random_uuid()::text, 'comision_fija', '450', now())
ON CONFLICT ("clave") DO UPDATE SET "valor" = EXCLUDED."valor", "updated_at" = now();
