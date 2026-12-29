'use client'
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { setEmpresaId } from '@/lib/empresa'
import { sesionVigente } from '@/lib/sesion'
import { inicioDe } from '@/lib/permisos'

// Entrada desde el icono del celular y desde los avisos:
// /abrir?e=<empresa>&a=<pantalla>. Deja escogida la empresa del aviso y abre la
// pantalla exacta; sin datos, abre la pantalla de inicio de quien entra.
export default function Abrir() {
  const router = useRouter()
  useEffect(() => {
    const ir = async () => {
      const u = JSON.parse(localStorage.getItem('maissy_usuario') || 'null')
      if (!u || !(await sesionVigente())) { router.replace('/entrar'); return }
      const p = new URLSearchParams(window.location.search)
      const empresa = p.get('e'), destino = p.get('a') || ''
      // Solo pantallas de MaissyPOS: nunca una direccion de otro sitio.
      const propio = /^\/[a-z]/i.test(destino)
      if (empresa && propio) {
        const { data } = await supabase.from('empresas').select('id').eq('id', empresa).maybeSingle()
        if (!data || (u.empresas && !u.empresas.includes(data.id))) { router.replace(inicioDe(u)); return }
        setEmpresaId(data.id)
      }
      router.replace(propio ? destino : inicioDe(u))
    }
    ir().catch(() => router.replace('/entrar'))
  }, [router])
  return null
}
