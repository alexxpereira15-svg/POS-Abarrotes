'use client'

import { useState, useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'
import { DollarSign, Plus, History, TrendingUp, ShieldCheck, RefreshCw, Landmark, Wallet, CheckCircle2 } from 'lucide-react'

interface CashMovement {
  id: string
  type: 'ENTRADA_EFECTIVO' | 'RETIRO_EFECTIVO' | 'VENTA_EFECTIVO' | 'ABONO_EFECTIVO'
  account_type?: 'EFECTIVO' | 'BANCO'
  amount: number
  concept: string
  created_at: string
  motivo?: string | null
  origen_saldo?: 'REINVERSION' | 'GANANCIA' | null
}

type OrigenSaldo = 'REINVERSION' | 'GANANCIA'
type AccionRetiro = 'GANANCIAS' | 'RESTOCK' | 'PROVEEDOR' | 'OTRO' | 'CIERRE_TOTAL' | 'ENTRADA'

// Clasifica un retiro: primero por las columnas nuevas; si son NULL (fila vieja),
// por el texto del concepto. El modal viejo solo tenía Ganancias / Proveedor /
// Cierre, así que un concepto desconocido se asume Ganancias (ver §4.3).
function classifyWithdrawal(m: CashMovement): { motivo: string; origen: OrigenSaldo | 'CIERRE' | null } {
  if (m.motivo === 'RESTOCK') return { motivo: 'Restock', origen: 'REINVERSION' }
  if (m.motivo === 'PROVEEDOR') return { motivo: 'Proveedor', origen: 'REINVERSION' }
  if (m.motivo === 'GANANCIAS') return { motivo: 'Ganancias', origen: 'GANANCIA' }
  if (m.motivo === 'OTRO') return { motivo: 'Otro', origen: m.origen_saldo ?? null }
  if (m.motivo === 'CIERRE') return { motivo: 'Cierre de ciclo', origen: 'CIERRE' }
  const c = (m.concept || '').toUpperCase()
  if (c.includes('CIERRE DE CICLO')) return { motivo: 'Cierre de ciclo', origen: 'CIERRE' }
  if (c.includes('PROVEEDOR')) return { motivo: 'Proveedor', origen: 'REINVERSION' }
  if (c.includes('RESTOCK')) return { motivo: 'Restock', origen: 'REINVERSION' }
  if (c.includes('GANANCIAS')) return { motivo: 'Ganancias', origen: 'GANANCIA' }
  return { motivo: 'Otro', origen: 'GANANCIA' }
}

export default function CashPage() {
  const supabase = createClient()

  const [movements, setMovements] = useState<CashMovement[]>([])
  const [loading, setLoading] = useState(true)

  // Métricas Financieras del Ciclo Actual
  const [totalSalesVolume, setTotalSalesVolume] = useState(0)
  const [totalCostVolume, setTotalCostVolume] = useState(0)
  const [totalProfit, setTotalProfit] = useState(0)
  const [totalSalesCount, setTotalSalesCount] = useState(0)

  // Modales
  const [showModal, setShowModal] = useState(false)
  const [accion, setAccion] = useState<AccionRetiro>('GANANCIAS')
  const [origenOtro, setOrigenOtro] = useState<OrigenSaldo>('REINVERSION')
  const [notaRetiro, setNotaRetiro] = useState('')
  const [overWarning, setOverWarning] = useState<{ bucket: OrigenSaldo; available: number; amount: number } | null>(null)
  const [accountType, setAccountType] = useState<'EFECTIVO' | 'BANCO'>('EFECTIVO')
  const [amount, setAmount] = useState('')
  const [customConcept, setCustomConcept] = useState('')
  const [processing, setProcessing] = useState(false)

  // Saldos disponibles del ciclo (se mueven con los retiros)
  const [reinvestmentAvailable, setReinvestmentAvailable] = useState(0)
  const [profitAvailable, setProfitAvailable] = useState(0)
  const [reinvestmentWithdrawn, setReinvestmentWithdrawn] = useState(0)
  const [profitWithdrawn, setProfitWithdrawn] = useState(0)

  // Helper para cambiar de acción en el modal (resetea la advertencia y prellena el monto)
  const pickAccion = (a: AccionRetiro) => {
    setAccion(a)
    setOverWarning(null)
    if (a === 'GANANCIAS') setAmount(profitAvailable > 0 ? profitAvailable.toFixed(2) : '')
    else if (a === 'CIERRE_TOTAL') setAmount((reinvestmentAvailable + profitAvailable).toFixed(2))
    else setAmount('')
  }

  const fetchData = async () => {
    setLoading(true)

    try {
      // 1. Obtener movimientos de caja
      const { data: movData } = await supabase
        .from('cash_movements')
        .select('*')
        .order('created_at', { ascending: false })

      const allMovements = (movData || []) as CashMovement[]
      setMovements(allMovements)

      // Encontrar la fecha del último "CIERRE DE CICLO" (define el ciclo de caja actual)
      const lastCycleClosure = allMovements.find(m =>
        m.type === 'RETIRO_EFECTIVO' && (m.concept || '').toUpperCase().includes('CIERRE DE CICLO')
      )

      let cycleStartDateIso: string | null = null
      if (lastCycleClosure) {
        cycleStartDateIso = lastCycleClosure.created_at
      }
      const inCycle = (d: string) => !cycleStartDateIso || new Date(d) > new Date(cycleStartDateIso)

      // 2. Ventas de contado PAGADA en el ciclo actual (igual que antes)
      let salesQuery = supabase
        .from('sales')
        .select('id, created_at, status')
        .eq('status', 'PAGADA')

      if (cycleStartDateIso) {
        salesQuery = salesQuery.gt('created_at', cycleStartDateIso)
      }

      const { data: salesData } = await salesQuery

      let salesSum = 0
      let costSum = 0
      let itemCount = 0

      if (salesData && salesData.length > 0) {
        const paidSaleIds = salesData.map(s => s.id)

        const { data: itemsData } = await supabase
          .from('sale_items')
          .select('quantity, subtotal, unit_price, unit_cost')
          .in('sale_id', paidSaleIds)

        if (itemsData) {
          itemsData.forEach((item: any) => {
            const subtotal = Number(item.subtotal) || 0
            const frozenCostUnit = item.unit_cost !== null && item.unit_cost !== undefined ? Number(item.unit_cost) : 0
            const itemCost = frozenCostUnit * (Number(item.quantity) || 1)

            salesSum += subtotal
            costSum += itemCost
          })
          itemCount = itemsData.length
        }
      }

      // 3. CASCADA COSTO-PRIMERO para ventas a crédito (reemplaza OPCIÓN 2).
      // Los abonos están ligados a cliente + ciclo, no a venta: el reparto es por
      // cliente, FIFO por fecha de venta; dentro de cada venta, el abono cubre
      // primero el costo y lo que sobra es ganancia.
      const { data: creditSalesData } = await supabase
        .from('sales')
        .select('id, customer_id, total_amount, created_at')
        .eq('payment_type', 'CREDITO')
        .neq('status', 'CANCELADA')
        .order('created_at', { ascending: true })

      const creditSales = creditSalesData || []

      let creditItems: any[] = []
      if (creditSales.length > 0) {
        const { data: itemsData } = await supabase
          .from('sale_items')
          .select('sale_id, quantity, subtotal, unit_cost')
          .in('sale_id', creditSales.map((s: any) => s.id))
        creditItems = itemsData || []
      }

      // Abonos: todos los métodos (efectivo y transferencia). Los de transferencia
      // no generan movimiento de caja, así que solo aparecen aquí.
      const { data: paymentsData } = await supabase
        .from('customer_payments')
        .select('id, customer_id, amount, created_at')
        .order('created_at', { ascending: true })

      const payments = paymentsData || []

      let creditCostInCycle = 0
      let creditProfitInCycle = 0

      if (creditSales.length > 0) {
        const saleCost = new Map<string, number>()
        const saleTotal = new Map<string, number>()
        const saleDate = new Map<string, string>()
        creditSales.forEach((s: any) => {
          saleCost.set(s.id, 0)
          saleTotal.set(s.id, Number(s.total_amount) || 0)
          saleDate.set(s.id, s.created_at)
        })
        creditItems.forEach((it: any) => {
          const c = (Number(it.unit_cost) || 0) * (Number(it.quantity) || 0)
          saleCost.set(it.sale_id, (saleCost.get(it.sale_id) || 0) + c)
        })

        const salesByCustomer = new Map<string, string[]>()
        creditSales.forEach((s: any) => {
          if (!s.customer_id) return
          if (!salesByCustomer.has(s.customer_id)) salesByCustomer.set(s.customer_id, [])
          salesByCustomer.get(s.customer_id)!.push(s.id)
        })

        const paymentsByCustomer = new Map<string, { amount: number; created_at: string }[]>()
        payments.forEach((p: any) => {
          if (!p.customer_id) return
          if (!paymentsByCustomer.has(p.customer_id)) paymentsByCustomer.set(p.customer_id, [])
          paymentsByCustomer.get(p.customer_id)!.push({ amount: Number(p.amount) || 0, created_at: p.created_at })
        })

        salesByCustomer.forEach((saleIds, customerId) => {
          const pays = paymentsByCustomer.get(customerId) || []
          const pending = saleIds.map(id => ({
            date: saleDate.get(id)!,
            costLeft: saleCost.get(id) || 0,
            profitLeft: Math.max(0, (saleTotal.get(id) || 0) - (saleCost.get(id) || 0)),
          }))
          let eligible = 0 // ventas creadas hasta la fecha del abono en curso
          for (const pay of pays) {
            let remaining = pay.amount
            while (eligible < pending.length && new Date(pending[eligible].date) <= new Date(pay.created_at)) eligible++
            for (let i = 0; i < eligible && remaining > 0; i++) {
              const s = pending[i]
              const toCost = Math.min(remaining, s.costLeft)
              if (toCost > 0) {
                s.costLeft -= toCost
                remaining -= toCost
                if (inCycle(pay.created_at)) creditCostInCycle += toCost
              }
              const toProfit = Math.min(remaining, s.profitLeft)
              if (toProfit > 0) {
                s.profitLeft -= toProfit
                remaining -= toProfit
                if (inCycle(pay.created_at)) creditProfitInCycle += toProfit
              }
            }
            // Sobrante sin deuda registrada (pago sin venta): se cuenta como ganancia.
            if (remaining > 0 && inCycle(pay.created_at)) creditProfitInCycle += remaining
          }
        })
      }

      // Cobrado a crédito en el ciclo (todos los métodos). Los abonos de clientes
      // sin ventas registradas también entran aquí; al no tener costo asignado,
      // quedan como ganancia en la resta de abajo (dinero sin costo registrado).
      const creditCollectedInCycle = payments
        .filter((p: any) => inCycle(p.created_at))
        .reduce((acc: number, p: any) => acc + (Number(p.amount) || 0), 0)

      const totalCombinedSales = salesSum + creditCollectedInCycle
      const totalCombinedCost = costSum + creditCostInCycle

      setTotalSalesVolume(totalCombinedSales)
      setTotalCostVolume(totalCombinedCost)
      setTotalProfit(totalCombinedSales - totalCombinedCost)
      setTotalSalesCount(itemCount)

      // 4. SALDOS DISPONIBLES: lo cobrado en el ciclo menos lo retirado por motivo.
      const cycleMovements = cycleStartDateIso
        ? allMovements.filter(m => new Date(m.created_at) > new Date(cycleStartDateIso!))
        : allMovements

      let reimbWithdrawn = 0
      let profitWithdrawn = 0
      cycleMovements
        .filter(m => m.type === 'RETIRO_EFECTIVO')
        .forEach(m => {
          const cls = classifyWithdrawal(m)
          if (cls.origen === 'REINVERSION') reimbWithdrawn += Number(m.amount) || 0
          else if (cls.origen === 'GANANCIA') profitWithdrawn += Number(m.amount) || 0
          // 'CIERRE': el cierre es el marcador de inicio del ciclo, no descuenta.
        })

      setReinvestmentWithdrawn(reimbWithdrawn)
      setProfitWithdrawn(profitWithdrawn)
      setReinvestmentAvailable(totalCombinedCost - reimbWithdrawn)
      setProfitAvailable((totalCombinedSales - totalCombinedCost) - profitWithdrawn)

    } catch (err) {
      console.error('Error en fetchData:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchData()
  }, [])

  // Registrar Retiro o Entrada
  const handleRegisterMovement = async (e: React.FormEvent) => {
    e.preventDefault()

    // Nota obligatoria para motivo OTRO
    if (accion === 'OTRO' && !notaRetiro.trim()) {
      alert('Escribe para qué es el retiro (nota).')
      return
    }

    let finalAmount = parseFloat(amount)
    let finalConcept = ''
    let motivoToSave: string | null = null
    let origenToSave: 'REINVERSION' | 'GANANCIA' | null = null

    if (accion === 'CIERRE_TOTAL') {
      // El cierre retira solo lo disponible (lo cobrado menos lo ya retirado en el
      // ciclo). Si no hubo retiros previos, es igual a totalSalesVolume.
      // Fórmula anterior (usar solo si se decide mantenerla): finalAmount = totalSalesVolume
      finalAmount = reinvestmentAvailable + profitAvailable
      finalConcept = `CIERRE DE CICLO (Inversión: $${reinvestmentAvailable.toFixed(2)} + Ganancia: $${profitAvailable.toFixed(2)})`
      motivoToSave = 'CIERRE'
    } else if (accion === 'GANANCIAS') {
      finalAmount = parseFloat(amount) || profitAvailable
      finalConcept = `Retiro de Ganancias Limpias`
      motivoToSave = 'GANANCIAS'
      origenToSave = 'GANANCIA'
    } else if (accion === 'RESTOCK') {
      finalAmount = parseFloat(amount)
      finalConcept = `Retiro para Restock`
      motivoToSave = 'RESTOCK'
      origenToSave = 'REINVERSION'
    } else if (accion === 'PROVEEDOR') {
      finalAmount = parseFloat(amount)
      finalConcept = `Pago a Proveedor (Surtido)`
      motivoToSave = 'PROVEEDOR'
      origenToSave = 'REINVERSION'
    } else if (accion === 'OTRO') {
      finalAmount = parseFloat(amount)
      finalConcept = `Retiro (Otro: ${notaRetiro.trim()})`
      motivoToSave = 'OTRO'
      origenToSave = origenOtro
    } else {
      finalAmount = parseFloat(amount)
      finalConcept = customConcept.trim() || 'Aportación de Capital / Entrada'
    }

    if (isNaN(finalAmount) || finalAmount <= 0) {
      alert('Ingresa un monto válido para registrar.')
      return
    }

    // Advertencia por saldo insuficiente: nunca negativo en silencio.
    // El primer envío solo muestra la advertencia; el segundo confirma.
    const targetBucket: 'REINVERSION' | 'GANANCIA' | null =
      accion === 'RESTOCK' || accion === 'PROVEEDOR' ? 'REINVERSION'
      : accion === 'GANANCIAS' ? 'GANANCIA'
      : accion === 'OTRO' ? origenOtro : null

    if (targetBucket) {
      const available = targetBucket === 'REINVERSION' ? reinvestmentAvailable : profitAvailable
      if (finalAmount > available) {
        const stillWarn = !overWarning || overWarning.amount !== finalAmount || overWarning.bucket !== targetBucket
        if (stillWarn) {
          setOverWarning({ bucket: targetBucket, available, amount: finalAmount })
          return
        }
      }
    }

    setProcessing(true)

    try {
      const type = accion === 'ENTRADA' ? 'ENTRADA_EFECTIVO' : 'RETIRO_EFECTIVO'

      const { error } = await supabase.from('cash_movements').insert({
        type,
        account_type: accountType,
        amount: finalAmount,
        concept: `${finalConcept} [${accountType}]`,
        motivo: motivoToSave,
        origen_saldo: origenToSave
      })

      if (error) throw error

      setShowModal(false)
      setAmount('')
      setCustomConcept('')
      setNotaRetiro('')
      setOverWarning(null)
      fetchData()
    } catch (err) {
      console.error(err)
      alert('Error al registrar movimiento.')
    } finally {
      setProcessing(false)
    }
  }

  // DETECCIÓN DE BANCO VS CAJÓN
  const isBankMovement = (m: CashMovement) => {
    if (m.account_type === 'BANCO') return true
    const conceptUpper = (m.concept || '').toUpperCase()
    return conceptUpper.includes('TRANSFERENCIA') || conceptUpper.includes('BANCO')
  }

  const cashIn = movements
    .filter(m => !isBankMovement(m) && m.type !== 'RETIRO_EFECTIVO')
    .reduce((acc, m) => acc + Number(m.amount), 0)

  const cashOut = movements
    .filter(m => !isBankMovement(m) && m.type === 'RETIRO_EFECTIVO')
    .reduce((acc, m) => acc + Number(m.amount), 0)

  const bankIn = movements
    .filter(m => isBankMovement(m) && m.type !== 'RETIRO_EFECTIVO')
    .reduce((acc, m) => acc + Number(m.amount), 0)

  const bankOut = movements
    .filter(m => isBankMovement(m) && m.type === 'RETIRO_EFECTIVO')
    .reduce((acc, m) => acc + Number(m.amount), 0)

  const cashBalance = cashIn - cashOut
  const bankBalance = bankIn - bankOut
  const totalBalance = cashBalance + bankBalance

  const profitMarginPercent = totalSalesVolume > 0 ? ((totalProfit / totalSalesVolume) * 100) : 0

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      
      {/* ENCABEZADO */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Control de Caja y Ciclos de Venta</h1>
          <p className="text-sm text-gray-500">
            Supervisa tus ganancias, la reinversión y los saldos independientes en efectivo y transferencias.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            onClick={fetchData}
            className="p-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl transition-colors"
            title="Actualizar datos"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={() => {
              pickAccion('GANANCIAS')
              setShowModal(true)
            }}
            className="py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold flex items-center gap-2 shadow-sm text-sm transition-all active:scale-[0.98]"
          >
            <Plus className="w-4 h-4" />
            Registrar Retiro / Cierre
          </button>
        </div>
      </div>

      {/* PANEL DEL CICLO ACTUAL */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        
        {/* Ventas Totales del Ciclo */}
        <div className="p-5 bg-gradient-to-br from-blue-900 to-blue-800 text-white rounded-2xl shadow-sm space-y-1 relative overflow-hidden">
          <div className="absolute -right-2 -bottom-2 opacity-10 text-white">
            <DollarSign className="w-24 h-24 stroke-1" />
          </div>
          <span className="text-[11px] font-bold text-blue-200 uppercase tracking-wider block">Ingresos Cobrados (Ciclo)</span>
          <p className="text-3xl font-black">${totalSalesVolume.toFixed(2)}</p>
          <p className="text-[10px] text-blue-300">Incluye ventas de contado + abonos cobrados (efectivo y transferencia)</p>
        </div>

        {/* Fondo de Reinversión Disponible */}
        <div className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm space-y-1">
          <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600" /> Fondo de Reinversión Disponible
          </span>
          <p className={`text-3xl font-extrabold ${reinvestmentAvailable < 0 ? 'text-red-600' : 'text-gray-800'}`}>
            ${reinvestmentAvailable.toFixed(2)}
          </p>
          <p className="text-[10px] text-gray-400">
            Cobrado: ${totalCostVolume.toFixed(2)} · Retirado para restock/proveedor: ${reinvestmentWithdrawn.toFixed(2)}
          </p>
        </div>

        {/* Ganancia Disponible */}
        <div className="p-5 bg-emerald-50 border border-emerald-200 rounded-2xl shadow-sm space-y-1">
          <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider block flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-600" /> Ganancia Disponible
          </span>
          <p className={`text-3xl font-black ${profitAvailable < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
            ${profitAvailable.toFixed(2)}
          </p>
          <p className="text-[10px] text-emerald-700/70">
            Cobrada: ${totalProfit.toFixed(2)} · Retirada: ${profitWithdrawn.toFixed(2)}
          </p>
          <div className="flex items-center gap-1 mt-1">
            <span className="text-[10px] font-bold bg-emerald-200 text-emerald-800 px-1.5 py-0.5 rounded">
              {profitMarginPercent.toFixed(1)}% margen
            </span>
          </div>
        </div>

      </div>

      <p className="text-[11px] text-gray-400 -mt-2">
        Cada abono cubre primero el costo de lo fiado; lo que sobra es ganancia.
      </p>

      {/* RECUADROS INDEPENDIENTES: EFECTIVO VS BANCOS */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        
        {/* Cajón de Efectivo */}
        <div className="p-4 bg-white border border-gray-200 rounded-2xl shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-emerald-100 text-emerald-700 rounded-xl">
              <Wallet className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-bold text-gray-500 uppercase block">Efectivo Físico en Cajón</span>
              <p className="text-xl font-black text-gray-900">${cashBalance.toFixed(2)}</p>
            </div>
          </div>
        </div>

        {/* Banco / Transferencias */}
        <div className="p-4 bg-white border border-gray-200 rounded-2xl shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-blue-100 text-blue-700 rounded-xl">
              <Landmark className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-bold text-gray-500 uppercase block">Banco / Transferencias</span>
              <p className="text-xl font-black text-blue-700">${bankBalance.toFixed(2)}</p>
            </div>
          </div>
        </div>

        {/* Total General */}
        <div className="p-4 bg-gray-900 text-white rounded-2xl shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-gray-800 text-emerald-400 rounded-xl">
              <DollarSign className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-bold text-gray-400 uppercase block">Total Líquido Disponible</span>
              <p className="text-xl font-black text-white">${totalBalance.toFixed(2)}</p>
            </div>
          </div>
        </div>

      </div>

      {/* HISTORIAL DE MOVIMIENTOS */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm">
        <div className="p-4 border-b border-gray-200 flex items-center justify-between bg-gray-50/50">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-gray-500" />
            <h3 className="font-bold text-gray-800 text-sm">Historial de Entradas, Retiros, Ventas y Abonos</h3>
          </div>
          <span className="text-xs text-gray-400 font-medium">{movements.length} registros</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200 text-[11px] font-semibold text-gray-500 uppercase">
                <th className="p-3">Fecha / Hora</th>
                <th className="p-3">Origen</th>
                <th className="p-3">Tipo</th>
                <th className="p-3">Concepto / Motivo</th>
                <th className="p-3 text-right">Monto</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {loading ? (
                <tr><td colSpan={5} className="p-6 text-center text-gray-400">Cargando movimientos...</td></tr>
              ) : movements.length === 0 ? (
                <tr><td colSpan={5} className="p-6 text-center text-gray-400">No hay movimientos registrados.</td></tr>
              ) : (
                movements.map(m => {
                  const isWithdrawal = m.type === 'RETIRO_EFECTIVO'
                  const isBank = isBankMovement(m)
                  const cls = isWithdrawal ? classifyWithdrawal(m) : null

                  return (
                    <tr key={m.id} className="hover:bg-gray-50/50 transition-colors">
                      <td className="p-3 text-gray-500 whitespace-nowrap">
                        {new Date(m.created_at).toLocaleString('es-MX', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </td>
                      <td className="p-3">
                        <span className={`font-bold px-2 py-0.5 rounded text-[10px] ${
                          isBank ? 'bg-blue-100 text-blue-800' : 'bg-emerald-100 text-emerald-800'
                        }`}>
                          {isBank ? 'BANCO' : 'EFECTIVO'}
                        </span>
                      </td>
                      <td className="p-3">
                        <span className={`font-bold px-2 py-0.5 rounded text-[10px] ${
                          isWithdrawal ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'
                        }`}>
                          {m.type.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="p-3 font-medium text-gray-800">
                        {m.concept}
                        {isWithdrawal && cls && (
                          <span className={`block mt-1 text-[10px] font-bold ${
                            cls.origen === 'REINVERSION' ? 'text-amber-700' : cls.origen === 'GANANCIA' ? 'text-emerald-700' : 'text-blue-700'
                          }`}>
                            {cls.origen === 'CIERRE' ? 'Cierre de ciclo'
                              : cls.origen ? `${cls.motivo} · de ${cls.origen === 'REINVERSION' ? 'Reinversión' : 'Ganancia'}`
                              : `${cls.motivo} · sin saldo asignado`}
                          </span>
                        )}
                      </td>
                      <td className={`p-3 text-right font-black ${isWithdrawal ? 'text-red-600' : 'text-green-600'}`}>
                        {isWithdrawal ? '-' : '+'}${Number(m.amount).toFixed(2)}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL REGISTRAR MOVIMIENTO / CIERRE DE CICLO */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 relative">
            <h3 className="text-lg font-bold text-gray-900">Registrar Retiro o Cierre</h3>

            <form onSubmit={handleRegisterMovement} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-gray-600">Selecciona el Tipo de Movimiento</label>
                <div className="grid grid-cols-2 gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => pickAccion('GANANCIAS')}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      accion === 'GANANCIAS' ? 'border-emerald-600 bg-emerald-50 text-emerald-900 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold text-xs block">Retirar Ganancias</span>
                    <span className="text-[10px] text-gray-500">Solo utilidades limpias · Disp: ${profitAvailable.toFixed(2)}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => pickAccion('RESTOCK')}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      accion === 'RESTOCK' ? 'border-amber-600 bg-amber-50 text-amber-900 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold text-xs block">Restock (Surtido)</span>
                    <span className="text-[10px] text-gray-500">Sale del fondo de reinversión · Disp: ${reinvestmentAvailable.toFixed(2)}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => pickAccion('PROVEEDOR')}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      accion === 'PROVEEDOR' ? 'border-amber-600 bg-amber-50 text-amber-900 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold text-xs block">Pago a Proveedor</span>
                    <span className="text-[10px] text-gray-500">Surtido de mercancía · Disp: ${reinvestmentAvailable.toFixed(2)}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => pickAccion('OTRO')}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      accion === 'OTRO' ? 'border-purple-600 bg-purple-50 text-purple-900 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold text-xs block">Otro (con nota)</span>
                    <span className="text-[10px] text-gray-500">Eliges de qué saldo sale</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => pickAccion('CIERRE_TOTAL')}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      accion === 'CIERRE_TOTAL' ? 'border-blue-600 bg-blue-50 text-blue-900 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold text-xs block">Cierre de Ciclo</span>
                    <span className="text-[10px] text-gray-500">Retiro general + reiniciar</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => pickAccion('ENTRADA')}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      accion === 'ENTRADA' ? 'border-green-600 bg-green-50 text-green-900 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold text-xs block">Entrada de Capital</span>
                    <span className="text-[10px] text-gray-500">Aportación a caja</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-gray-600">¿De qué cuenta sale / entra?</label>
                <div className="grid grid-cols-2 gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => setAccountType('EFECTIVO')}
                    className={`py-2 rounded-xl border text-xs font-bold transition-all ${
                      accountType === 'EFECTIVO' ? 'border-emerald-600 bg-emerald-50 text-emerald-800 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    💵 Cajón de Efectivo
                  </button>
                  <button
                    type="button"
                    onClick={() => setAccountType('BANCO')}
                    className={`py-2 rounded-xl border text-xs font-bold transition-all ${
                      accountType === 'BANCO' ? 'border-blue-600 bg-blue-50 text-blue-800 shadow-sm' : 'border-gray-200 text-gray-600'
                    }`}
                  >
                    🏦 Cuenta Bancaria
                  </button>
                </div>
              </div>

              {/* OTRO: de qué saldo sale + nota obligatoria */}
              {accion === 'OTRO' && (
                <div className="space-y-2">
                  <div>
                    <label className="text-xs font-semibold text-gray-600">¿De qué saldo sale?</label>
                    <div className="grid grid-cols-2 gap-2 mt-1">
                      <button type="button" onClick={() => { setOrigenOtro('REINVERSION'); setOverWarning(null) }}
                        className={`py-2 rounded-xl border text-xs font-bold ${origenOtro === 'REINVERSION' ? 'border-amber-600 bg-amber-50 text-amber-900' : 'border-gray-200 text-gray-600'}`}>
                        Fondo de reinversión (${reinvestmentAvailable.toFixed(2)})
                      </button>
                      <button type="button" onClick={() => { setOrigenOtro('GANANCIA'); setOverWarning(null) }}
                        className={`py-2 rounded-xl border text-xs font-bold ${origenOtro === 'GANANCIA' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-gray-200 text-gray-600'}`}>
                        Ganancia (${profitAvailable.toFixed(2)})
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-600">Nota / motivo *</label>
                    <input type="text" placeholder="Ej. Compra de dulces para surtir" value={notaRetiro}
                      onChange={(e) => setNotaRetiro(e.target.value)}
                      className="w-full mt-1 p-2.5 bg-gray-50 border rounded-xl text-sm text-gray-800" />
                  </div>
                </div>
              )}

              {/* Advertencia por saldo insuficiente */}
              {overWarning && (
                <div className="p-3 bg-red-50 border border-red-300 rounded-xl text-xs space-y-1">
                  <p className="font-bold text-red-800">⚠️ El monto supera el saldo disponible</p>
                  <p className="text-red-700">
                    Quieres retirar ${overWarning.amount.toFixed(2)} de {overWarning.bucket === 'REINVERSION' ? 'Fondo de reinversión' : 'Ganancia'},
                    pero solo hay ${overWarning.available.toFixed(2)} disponible. El saldo quedaría en
                    {' '}${(overWarning.available - overWarning.amount).toFixed(2)}.
                  </p>
                  <p className="text-red-600 italic">Si confirmas, el retiro se guarda de todos modos.</p>
                </div>
              )}

              {/* RESUMEN DEL CIERRE DE CICLO */}
              {accion === 'CIERRE_TOTAL' ? (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl space-y-1.5 text-xs">
                  <p className="font-bold text-blue-900 flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-blue-600" /> Desglose del Cierre
                  </p>
                  <div className="flex justify-between text-blue-800">
                    <span>Inversión a Reponer:</span>
                    <span className="font-bold">${reinvestmentAvailable.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-800 font-bold">
                    <span>Ganancia Limpia:</span>
                    <span>+${profitAvailable.toFixed(2)}</span>
                  </div>
                  <div className="pt-1 border-t border-blue-200 flex justify-between font-black text-blue-900 text-sm">
                    <span>Monto Total Retirado:</span>
                    <span>${(reinvestmentAvailable + profitAvailable).toFixed(2)}</span>
                  </div>
                  <p className="text-[10px] text-blue-600 italic">
                    Al confirmar, el marcador del ciclo actual se reiniciará a $0.00.
                  </p>
                </div>
              ) : (
                <div>
                  <label className="text-xs font-semibold text-gray-600">Monto ($) *</label>
                  <input
                    type="number"
                    required
                    step="0.50"
                    placeholder="Ej. 200"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full mt-1 p-2.5 bg-gray-50 border rounded-xl text-lg font-bold text-gray-800 focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowModal(false); setOverWarning(null) }}
                  className="flex-1 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-bold transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={processing}
                  className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition-all active:scale-[0.98]"
                >
                  {processing ? 'Guardando...' : overWarning ? 'Confirmar de todos modos' : 'Confirmar y Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  )
}
