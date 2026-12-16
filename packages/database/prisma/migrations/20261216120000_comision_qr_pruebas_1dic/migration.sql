-- Comisión (3,5% + $450) de 4 cobros por QR Bre-B de Cool Company del 1-dic-2026 que se hicieron con la comisión de QR en 0%.
-- Aprobado por el administrador de TrendPay el 16-dic-2026. Se descuentan $1.951 del saldo de Cool Company con un movimiento
-- de ajuste que aparece en su historial. Se aplica una sola vez: si el ajuste ya existe, o si esos 4 movimientos ya no están sin
-- comisión, no hace nada.
DO $$
DECLARE
  titular TEXT := 'f0ae3b74-5534-4b69-b354-0ab2808cc7f0';
  billetera TEXT;
  pendientes INT;
  total NUMERIC;
  antes NUMERIC;
BEGIN
  IF EXISTS (SELECT 1 FROM transactions WHERE codigo = 'AJU-COMQR-0112') THEN RETURN; END IF;

  SELECT COUNT(*) INTO pendientes FROM transactions
   WHERE codigo IN ('DEP-174802', 'DEP-347037', 'DEP-984264', 'DEP-967621')
     AND categoria = 'consigna' AND status = 'exitosa' AND comision_valor = 0;
  IF pendientes <> 4 THEN
    RAISE NOTICE 'Comisión de QR del 1-dic: se esperaban 4 movimientos sin comisión y hay %; no se aplica', pendientes;
    RETURN;
  END IF;

  SELECT id INTO billetera FROM wallets WHERE user_id = titular;
  IF billetera IS NULL THEN RETURN; END IF;

  -- Igual que calcularComision: el porcentaje redondeado hacia arriba al peso, más la parte fija
  SELECT SUM(CEIL(monto_bruto * 3.5 / 100) + 450) INTO total FROM transactions
   WHERE codigo IN ('DEP-174802', 'DEP-347037', 'DEP-984264', 'DEP-967621');

  UPDATE transactions
     SET comision_pct = 3.5,
         comision_valor = CEIL(monto_bruto * 3.5 / 100) + 450,
         monto_neto = monto_bruto - (CEIL(monto_bruto * 3.5 / 100) + 450)
   WHERE codigo IN ('DEP-174802', 'DEP-347037', 'DEP-984264', 'DEP-967621');

  -- El registro de cada cobro QR, para que «Mis ventas» calcule el mismo neto
  UPDATE kushki_payments
     SET comision_pct = 3.5, comision_fija = 450
   WHERE metodo = 'breb' AND estado = 'completado' AND comision_pct = 0 AND comision_fija = 0
     AND monto IN (1000, 1100, 1200)
     AND created_at >= '2026-12-01T00:00:00Z' AND created_at < '2026-12-02T05:00:00Z'
     AND user_id IN (SELECT id FROM users WHERE id = titular OR cuenta_padre_id = titular);

  SELECT saldo INTO antes FROM wallets WHERE id = billetera FOR UPDATE;
  UPDATE wallets SET saldo = saldo - total, updated_at = NOW() WHERE id = billetera;

  INSERT INTO transactions (id, wallet_id, user_id, codigo, categoria, descripcion, monto_bruto, comision_pct, comision_valor, monto_neto,
                            saldo_antes, saldo_despues, status, metadata, created_at)
  VALUES (gen_random_uuid()::text, billetera, titular, 'AJU-COMQR-0112', 'ajuste',
          'Comisión de 4 cobros QR del 1-dic que se hicieron sin comisión (3,5% + $450 c/u)',
          total, 0, 0, -total, antes, antes - total, 'exitosa',
          jsonb_build_object('motivo', 'comision_qr_sin_cobrar', 'movimientos', jsonb_build_array('DEP-174802', 'DEP-347037', 'DEP-984264', 'DEP-967621')),
          NOW());
END $$;
