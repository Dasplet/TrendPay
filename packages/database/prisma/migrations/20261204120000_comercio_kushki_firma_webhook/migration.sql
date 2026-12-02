-- Firma de webhooks (Webhook signature) de cada Branch de Kushki, cifrada: cada comercio firma sus avisos con la suya
ALTER TABLE "comercios_kushki" ADD COLUMN "webhook_secret_cifrado" TEXT;
