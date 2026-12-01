-- Retiros con las llaves del Branch de cada cliente (apagado por defecto) y registro de con cuáles se envió cada retiro
ALTER TABLE "comercios_kushki" ADD COLUMN "dispersion_activa" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "withdrawals" ADD COLUMN "payout_comercio_id" TEXT;
