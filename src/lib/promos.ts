import type { Product } from '@/types'

export interface PromoFields {
  promo_type?: string | null
  promo_qty?: number | null
  promo_price?: number | null
  promo_ends_at?: string | null
  price: number
}

type PromoItem = PromoFields & { quantity: number }

/** Una oferta (SALE) aplica si tiene precio válido y su fecha de fin no ha pasado. */
export function isSaleActive(p: PromoFields, now: Date = new Date()): boolean {
  if (p.promo_type !== 'SALE') return false
  if (!p.promo_price || p.promo_price <= 0) return false
  if (!p.promo_ends_at) return true
  return new Date(p.promo_ends_at).getTime() > now.getTime()
}

/** El precio por volumen aplica cuando la cantidad alcanza el mínimo de piezas. */
export function isBulkActive(p: PromoFields, quantity: number): boolean {
  return (
    p.promo_type === 'BULK' &&
    !!p.promo_qty &&
    p.promo_qty > 0 &&
    !!p.promo_price &&
    p.promo_price > 0 &&
    quantity >= p.promo_qty
  )
}

/** Precio por pieza efectivo para la cantidad dada (oferta o volumen, si aplican). */
export function getEffectiveUnitPrice(p: PromoFields, quantity: number): number {
  if (isSaleActive(p)) return p.promo_price as number
  if (isBulkActive(p, quantity)) return p.promo_price as number
  return p.price
}

/** Subtotal de una línea del carrito con la promoción aplicada (combo, volumen u oferta). */
export function calculateItemSubtotal(item: PromoItem): number {
  const { price, quantity, promo_type, promo_qty, promo_price } = item

  if (promo_type === 'COMBO_QTY' && promo_qty && promo_qty > 0 && promo_price && promo_price > 0) {
    const combos = Math.floor(quantity / promo_qty)
    const remainder = quantity % promo_qty
    return combos * promo_price + remainder * price
  }

  if (isBulkActive(item, quantity)) {
    return quantity * (promo_price as number)
  }

  if (isSaleActive(item)) {
    return quantity * (promo_price as number)
  }

  return price * quantity
}

/** ¿La línea del carrito tiene alguna promoción aplicada en este momento? */
export function hasPromoApplied(item: PromoItem): boolean {
  if (item.promo_type === 'COMBO_QTY' && item.promo_qty && item.quantity >= item.promo_qty) return true
  if (isBulkActive(item, item.quantity)) return true
  if (isSaleActive(item)) return true
  return false
}

/** Texto de la etiqueta de promoción para la tarjeta del producto, o null si no hay promo activa. */
export function getPromoBadge(p: PromoFields): string | null {
  if (p.promo_type === 'COMBO_QTY' && p.promo_qty && p.promo_price) {
    return `${p.promo_qty}x$${Number(p.promo_price).toFixed(2)}`
  }
  if (p.promo_type === 'BULK' && p.promo_qty && p.promo_price) {
    return `¡${p.promo_qty} o más a $${Number(p.promo_price).toFixed(2)} c/u!`
  }
  if (isSaleActive(p)) {
    return `¡OFERTA! Antes $${Number(p.price).toFixed(2)}, ahora $${Number(p.promo_price).toFixed(2)}`
  }
  return null
}

export type { Product }
