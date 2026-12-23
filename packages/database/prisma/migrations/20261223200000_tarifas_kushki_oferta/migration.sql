-- Tarifas de Kushki según su oferta comercial a TrendPay (confirmadas por el administrador el 23-dic-2026): tarjeta en línea nacional
-- 2,5% + $450 (3,9% + $1.800 es solo la internacional), rechazadas $370, devoluciones $1.850 y todas + IVA. Solo cambia el cálculo de
-- la rentabilidad: no toca saldos ni lo que se les cobra a los comercios. PayOut no venía en la oferta y se deja como está.
DO $$
DECLARE
  antes TEXT;
  despues TEXT;
BEGIN
  SELECT valor INTO antes FROM configs WHERE clave = 'tarifas_kushki';
  IF antes IS NULL THEN RETURN; END IF; -- sin configuración guardada se usan las de por defecto, que ya son estas
  despues := (antes::jsonb || '{"datafono":{"pct":2.5,"fija":450},"tarjeta":{"pct":2.5,"fija":450},"breb":{"pct":0.5,"fija":500},"pse":{"pct":0.5,"fija":500},"rechazada":{"pct":0,"fija":370},"devolucion":{"pct":0,"fija":1850},"ivaPct":19,"ivaPayoutPct":19}'::jsonb)::text;
  UPDATE configs SET valor = despues, updated_at = NOW() WHERE clave = 'tarifas_kushki';
END $$;
