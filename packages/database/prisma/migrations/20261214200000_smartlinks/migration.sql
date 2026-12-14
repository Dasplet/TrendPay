-- Los pagos por link de pago de Kushki se llaman "Smartlinks" (nombre del punto de venta y de los movimientos)
UPDATE terminales_kushki SET alias = 'Smartlink' WHERE serial LIKE 'LINK-%';
UPDATE transactions SET descripcion = REPLACE(descripcion, 'Pago por link de pago · Link de pago', 'Pago por Smartlink · Smartlink')
  WHERE descripcion LIKE 'Pago por link de pago%';
UPDATE transactions SET descripcion = REPLACE(descripcion, 'Reembolso de pago por link · Link de pago', 'Reembolso de pago por Smartlink · Smartlink')
  WHERE descripcion LIKE 'Reembolso de pago por link%';
