'use client'

import { useEffect, useState } from 'react'
import { Package } from 'lucide-react'

interface ProductImageProps {
  src?: string | null
  alt: string
  /** Clases de la caja (medida fija, p. ej. "aspect-square w-full rounded-xl"). */
  className?: string
  /** Tamaño del icono del placeholder. */
  iconClassName?: string
}

/**
 * Imagen de producto con caja de medida fija y recorte uniforme.
 * Si no hay link o la imagen falla al cargar, muestra un placeholder
 * en vez de dejar el hueco roto.
 */
export default function ProductImage({ src, alt, className = '', iconClassName = 'w-8 h-8' }: ProductImageProps) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  if (!src || failed) {
    return (
      <div className={`bg-gray-100 flex items-center justify-center text-gray-300 ${className}`}>
        <Package className={`${iconClassName} stroke-1`} />
      </div>
    )
  }

  return (
    <div className={`overflow-hidden bg-gray-50 ${className}`}>
      <img src={src} alt={alt} onError={() => setFailed(true)} className="w-full h-full object-cover" />
    </div>
  )
}
