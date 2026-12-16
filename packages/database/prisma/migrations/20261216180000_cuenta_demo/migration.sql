-- Cuenta de demostración: dinero ficticio, aislada de Kushki, de los bancos y de las cifras del panel de administración
ALTER TABLE "users" ADD COLUMN "es_demo" BOOLEAN NOT NULL DEFAULT false;
