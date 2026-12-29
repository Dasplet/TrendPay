-- Datos de quien pagó en línea (nombre, documento, correo, banco, CUS) tal como los entrega Kushki. Cifrados: son datos personales.
ALTER TABLE "cobros_datafono" ADD COLUMN "cliente_cif" TEXT;
