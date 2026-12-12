-- Motivos de retiro en Caja. Solo columnas aditivas y anulables.
-- Aplicar PRIMERO en el espejo POS-Abarrotes-PRUEBAS. A producción solo con el PR.
alter table public.cash_movements
  add column if not exists motivo text,
  add column if not exists origen_saldo text;
-- motivo: 'RESTOCK' | 'GANANCIAS' | 'PROVEEDOR' | 'OTRO' | 'CIERRE' (NULL en filas viejas)
-- origen_saldo: 'REINVERSION' | 'GANANCIA' (NULL en filas viejas, entradas y cierres)
