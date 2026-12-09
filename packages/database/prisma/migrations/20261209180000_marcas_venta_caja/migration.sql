-- "Modo caja": ventas anotadas por el cajero en el datáfono, para saber en qué caja se hizo cada venta
CREATE TABLE "marcas_venta_caja" (
    "id" TEXT NOT NULL,
    "titular_id" TEXT NOT NULL,
    "terminal_id" TEXT NOT NULL,
    "registrada_por" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "cobro_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marcas_venta_caja_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "marcas_venta_caja_cobro_id_key" ON "marcas_venta_caja"("cobro_id");
CREATE INDEX "marcas_venta_caja_titular_id_created_at_idx" ON "marcas_venta_caja"("titular_id", "created_at");
CREATE INDEX "marcas_venta_caja_terminal_id_created_at_idx" ON "marcas_venta_caja"("terminal_id", "created_at");
