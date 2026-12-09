-- Los cobros con QR Bre-B (y consignaciones) que hizo una tienda quedan marcados con esa tienda, como las ventas con datáfono
UPDATE "transactions" t
SET "sede_id" = t."user_id"
FROM "users" u
WHERE u."id" = t."user_id"
  AND u."cuenta_padre_id" IS NOT NULL
  AND t."categoria" = 'consigna'
  AND t."sede_id" IS NULL;
