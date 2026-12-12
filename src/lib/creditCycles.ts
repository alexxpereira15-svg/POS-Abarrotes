import { createClient } from '@/lib/supabase/client'

type Supabase = ReturnType<typeof createClient>

export interface CreditCycle {
  id: string
  customer_id: string
  opened_at: string
  closed_at: string | null
}

// Devuelve el ciclo abierto del cliente; si no hay ninguno, crea uno nuevo.
// Un cliente nunca tiene más de un ciclo abierto.
export async function getOrCreateOpenCycle(
  supabase: Supabase,
  customerId: string
): Promise<CreditCycle> {
  const { data } = await supabase
    .from('credit_cycles')
    .select('*')
    .eq('customer_id', customerId)
    .is('closed_at', null)
    .order('opened_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (data) return data as CreditCycle

  const { data: created, error } = await supabase
    .from('credit_cycles')
    .insert({ customer_id: customerId })
    .select()
    .single()

  if (error || !created) throw new Error('No se pudo abrir el ciclo de cuenta.')

  return created as CreditCycle
}

// Cierra el ciclo cuando la deuda queda en $0. Si el saldo sigue mayor a 0,
// el ciclo permanece abierto.
export async function closeCycleIfPaidOff(
  supabase: Supabase,
  cycleId: string,
  newBalance: number
): Promise<void> {
  if (newBalance > 0) return
  await supabase
    .from('credit_cycles')
    .update({ closed_at: new Date().toISOString() })
    .eq('id', cycleId)
}
