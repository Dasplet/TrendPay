-- Llave privada de la credencial "Kushki One" de la empresa (consola de Kushki, cuenta card present > Branches): firma las
-- consultas a cada datafono por su serial. Es distinta de la llave con la que se sincronizan las ventas.
ALTER TABLE "comercios_kushki_one" ADD COLUMN "kushki_one_code_cifrado" TEXT;
