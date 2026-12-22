-- Borra 3 retiros de prueba de Cool Company del 4-dic-2026 (hora de Colombia), pedido por el administrador:
--   12:44 $10.000 rechazado · 12:45 $10.000 rechazado · 12:54 $5.000 procesado (ticket 1796406858636916)
-- con sus movimientos (3 salidas y 2 devoluciones). El saldo de la billetera NO se toca.
-- Si no encuentra exactamente eso, no borra nada. Un error aquí tampoco detiene el arranque del servidor.
-- Copia de lo borrado (sin cuenta ni cédula): audit_log, acción ELIMINAR_RETIROS_PRUEBA.
DO $$
DECLARE
  ids      TEXT[];
  salidas  TEXT[];
  reversos TEXT[];
  duenos   INT;
  admin_id TEXT;
  copia    JSONB;
BEGIN
  SELECT array_agg(w.id), COUNT(DISTINCT COALESCE(u.cuenta_padre_id, u.id)) INTO ids, duenos
  FROM withdrawals w JOIN users u ON u.id = w.user_id
  WHERE u.es_demo = false AND w.banco_nombre = 'Bancolombia' AND (
    (w.status = 'rechazado' AND w.monto = 10000 AND w.created_at >= '2026-12-04 17:44:00' AND w.created_at < '2026-12-04 17:46:00')
    OR (w.status = 'procesado' AND w.monto = 5000 AND w.payout_ticket = '1796406858636916'
        AND w.created_at >= '2026-12-04 17:54:00' AND w.created_at < '2026-12-04 17:55:00'));

  SELECT array_agg(t.id) INTO salidas FROM transactions t
  WHERE t.categoria = 'retiro' AND t.metadata->>'withdrawalId' = ANY(ids);

  -- La devolución no guarda el id del retiro: se reconoce por billetera, monto y porque se creó al momento del rechazo
  SELECT array_agg(DISTINCT r.id) INTO reversos
  FROM withdrawals w
  JOIN transactions s ON s.metadata->>'withdrawalId' = w.id
  JOIN transactions r ON r.wallet_id = s.wallet_id AND r.user_id = w.user_id
  WHERE w.id = ANY(ids) AND w.status = 'rechazado' AND r.categoria = 'retiro' AND r.monto_neto = w.monto
    AND r.descripcion LIKE 'Reverso de retiro rechazado%'
    AND ABS(EXTRACT(EPOCH FROM (r.created_at - w.aprobado_at))) < 10;

  SELECT id INTO admin_id FROM users WHERE rol = 'admin' ORDER BY created_at LIMIT 1;

  IF COALESCE(cardinality(ids), 0) <> 3 OR duenos <> 1 OR COALESCE(cardinality(salidas), 0) <> 3
     OR COALESCE(cardinality(reversos), 0) <> 2 OR admin_id IS NULL THEN
    RAISE NOTICE 'Retiros de prueba: no coinciden (retiros %, salidas %, devoluciones %); no se borra nada',
      COALESCE(cardinality(ids), 0), COALESCE(cardinality(salidas), 0), COALESCE(cardinality(reversos), 0);
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'motivo', 'Retiros de prueba del 4-dic-2026 borrados a pedido del administrador (el saldo no cambió)',
    'retiros', (SELECT jsonb_agg(to_jsonb(w) - 'numero_cuenta' - 'cedula_titular' - 'payout_respuestas') FROM withdrawals w WHERE w.id = ANY(ids)),
    'movimientos', (SELECT jsonb_agg(to_jsonb(t)) FROM transactions t WHERE t.id = ANY(salidas || reversos))
  ) INTO copia;

  DELETE FROM transactions WHERE id = ANY(salidas || reversos);
  DELETE FROM withdrawals WHERE id = ANY(ids);
  INSERT INTO audit_log (id, user_id, accion, tabla, datos)
  VALUES (gen_random_uuid()::text, admin_id, 'ELIMINAR_RETIROS_PRUEBA', 'withdrawals', copia);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Retiros de prueba: no se borró nada (%)', SQLERRM;
END $$;
