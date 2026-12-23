-- Para qué es cada retiro (lo escribe quien lo pide; obligatorio desde ahora, vacío en los retiros anteriores)
ALTER TABLE "withdrawals" ADD COLUMN "concepto" TEXT;
