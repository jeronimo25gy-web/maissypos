'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import MaissytoLogo from '@/components/MaissytoLogo'

const ROJO = 'var(--rojo, #C41230)'

// Boton flotante: solo el icono, pegado a un borde. Se puede arrastrar con el
// dedo o el mouse; al soltarlo se pega al borde mas cercano y recuerda el lugar.
// Un toque corto abre el chat; arrastrar no lo abre.
const TAM = 52 // tamano del boton en px
const MARGEN = 8 // separacion del borde de la pantalla
const UMBRAL = 6 // px que hay que mover para que cuente como arrastre
const CLAVE_POSICION = 'maissyto_posicion'
const ESPACIO_ABAJO = 150 // por defecto queda por encima de los botones de las hojas inferiores

function limitesPantalla() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null
  const ancho = vv?.width || window.innerWidth
  const alto = vv?.height || window.innerHeight
  return { ancho, alto, yMin: MARGEN + 16, yMax: Math.max(MARGEN + 16, alto - TAM - MARGEN - 24) }
}

function posicionInicial() {
  const { yMin, yMax, alto } = limitesPantalla()
  let guardada = null
  try { guardada = JSON.parse(localStorage.getItem(CLAVE_POSICION) || 'null') } catch {}
  const lado = guardada?.lado === 'izq' ? 'izq' : 'der'
  const fraccion = typeof guardada?.y === 'number' ? Math.min(1, Math.max(0, guardada.y)) : null
  const y = fraccion !== null
    ? yMin + fraccion * (yMax - yMin)
    : Math.min(yMax, Math.max(yMin, alto - TAM - ESPACIO_ABAJO))
  return { lado, y }
}

export default function MaissytoBoton({ onAbrir }) {
  // Solo se monta en el navegador (el panel carga despues de leer la sesion).
  const [pos, setPos] = useState(() => (typeof window === 'undefined' ? null : posicionInicial())) // { lado: 'izq' | 'der', y }
  const [arrastre, setArrastre] = useState(null) // { x, y } mientras se arrastra
  const inicio = useRef(null) // { px, py, x, y, movido, id, ultimo }
  const huboArrastre = useRef(false)

  useEffect(() => {
    const ajustar = () => setPos((p) => {
      if (!p) return p
      const { yMin, yMax } = limitesPantalla()
      return { ...p, y: Math.min(yMax, Math.max(yMin, p.y)) }
    })
    window.addEventListener('resize', ajustar)
    window.visualViewport?.addEventListener('resize', ajustar)
    return () => {
      window.removeEventListener('resize', ajustar)
      window.visualViewport?.removeEventListener('resize', ajustar)
    }
  }, [])

  const xDeLado = useCallback((lado) => {
    const { ancho } = limitesPantalla()
    return lado === 'izq' ? MARGEN : ancho - TAM - MARGEN
  }, [])

  if (!pos) return null

  const alPresionar = (e) => {
    if (e.button !== undefined && e.button !== 0) return
    inicio.current = { px: e.clientX, py: e.clientY, x: xDeLado(pos.lado), y: pos.y, movido: false, id: e.pointerId }
    huboArrastre.current = false
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch {}
  }

  const alMover = (e) => {
    const i = inicio.current
    if (!i || i.id !== e.pointerId) return
    const dx = e.clientX - i.px
    const dy = e.clientY - i.py
    if (!i.movido) {
      if (Math.hypot(dx, dy) < UMBRAL) return
      i.movido = true
      huboArrastre.current = true
    }
    const { ancho, yMin, yMax } = limitesPantalla()
    i.ultimo = {
      x: Math.min(ancho - TAM - MARGEN, Math.max(MARGEN, i.x + dx)),
      y: Math.min(yMax, Math.max(yMin, i.y + dy)),
    }
    setArrastre(i.ultimo)
  }

  const alSoltar = (e) => {
    const i = inicio.current
    if (!i || i.id !== e.pointerId) return
    inicio.current = null
    if (!i.movido || !i.ultimo) { setArrastre(null); return }
    const { ancho, yMin, yMax } = limitesPantalla()
    const lado = i.ultimo.x + TAM / 2 < ancho / 2 ? 'izq' : 'der'
    const nueva = { lado, y: i.ultimo.y }
    setPos(nueva)
    setArrastre(null)
    try {
      localStorage.setItem(CLAVE_POSICION, JSON.stringify({ lado, y: yMax > yMin ? (nueva.y - yMin) / (yMax - yMin) : 0 }))
    } catch {}
  }

  const alCancelar = () => { inicio.current = null; setArrastre(null) }

  const alTocar = () => {
    // Despues de un arrastre el navegador puede disparar click: no abrir.
    if (huboArrastre.current) { huboArrastre.current = false; return }
    onAbrir()
  }

  const x = arrastre ? arrastre.x : xDeLado(pos.lado)
  const y = arrastre ? arrastre.y : pos.y

  return (
    <button
      type="button"
      aria-label="Abrir Maissyto"
      title="Maissyto. Toque para abrir o arrastre para mover."
      onClick={alTocar}
      onPointerDown={alPresionar}
      onPointerMove={alMover}
      onPointerUp={alSoltar}
      onPointerCancel={alCancelar}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-40 rounded-full flex items-center justify-center select-none"
      style={{
        left: 0,
        top: 0,
        width: TAM,
        height: TAM,
        transform: `translate3d(${x}px, ${y}px, 0)${arrastre ? ' scale(1.08)' : ''}`,
        transition: arrastre ? 'none' : 'transform .22s cubic-bezier(.2,.8,.2,1)',
        background: '#fff',
        border: `3px solid ${ROJO}`,
        boxShadow: arrastre ? '0 14px 34px rgba(28,27,25,.35)' : '0 8px 22px rgba(28,27,25,.25)',
        touchAction: 'none',
        WebkitTapHighlightColor: 'transparent',
        WebkitUserSelect: 'none',
        cursor: arrastre ? 'grabbing' : 'pointer',
      }}
    >
      <span aria-hidden="true" className="pointer-events-none flex"><MaissytoLogo size={36} /></span>
    </button>
  )
}
