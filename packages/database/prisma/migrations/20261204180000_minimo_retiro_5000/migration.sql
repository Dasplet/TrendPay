-- Monto mínimo de retiro a banco: $5.000
INSERT INTO "configs" ("id", "clave", "valor", "updated_at") VALUES
  (gen_random_uuid()::text, 'monto_minimo_retiro', '5000', now())
ON CONFLICT ("clave") DO UPDATE SET "valor" = EXCLUDED."valor", "updated_at" = now();
