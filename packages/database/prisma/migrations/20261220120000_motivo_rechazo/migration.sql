-- Por qué y cuándo se rechazó cada consignación (QR cancelado por la tienda, vencido o rechazado por Kushki/banco)
ALTER TABLE "kushki_payments" ADD COLUMN "motivo_rechazo" TEXT;
ALTER TABLE "kushki_payments" ADD COLUMN "rechazado_at" TIMESTAMP(3);
ALTER TABLE "kushki_payments" ADD COLUMN "estado_kushki_rechazo" TEXT;
