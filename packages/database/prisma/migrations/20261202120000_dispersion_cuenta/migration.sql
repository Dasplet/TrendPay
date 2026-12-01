-- Con qué llaves salen los retiros directos de un cliente: la cuenta de payouts de TrendPay (por defecto) o su propio Branch
ALTER TABLE "comercios_kushki" ADD COLUMN "dispersion_cuenta" TEXT NOT NULL DEFAULT 'trendpay';
