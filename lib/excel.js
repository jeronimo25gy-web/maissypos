'use client'
// Excel con el formato de MaissyPOS para todo el sistema: título, empresa y
// periodo arriba; títulos de columna en negrilla con línea; pesos, cantidades,
// porcentajes y fechas con su formato (siguen siendo números para sumar);
// anchos a la medida, títulos fijos al bajar, filtros y total al final. Sin
// rellenos de color: se ve bien en pantalla y al imprimir.

const TINTA = 'FF1C1B19'
const GRIS = 'FF5A5750'
const LINEA = 'FFC9C5BA'

export const FORMATOS = {
  pesos: '"$"#,##0;[Red]-"$"#,##0',
  num: '#,##0.##',
  entero: '#,##0',
  pct: '0.0%',
  fecha: 'dd/mm/yyyy',
}

export async function nuevoLibro() {
  const mod = await import('exceljs/dist/exceljs.min.js')
  const ExcelJS = mod.default || mod
  const libro = new ExcelJS.Workbook()
  libro.creator = 'MaissyPOS'
  libro.created = new Date()
  return libro
}

const nombreHoja = (t, usados) => {
  const base = String(t || 'Hoja').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Hoja'
  let n = base, k = 2
  while (usados.has(n.toLowerCase())) n = `${base.slice(0, 27)} ${k++}`
  usados.add(n.toLowerCase())
  return n
}

// Texto como se vería en la celda, para calcular el ancho de la columna.
const comoTexto = (v, tipo) => {
  if (v == null || v === '') return ''
  if (typeof v === 'number') {
    if (tipo === 'pesos') return '$' + Math.round(v).toLocaleString('es-CO')
    if (tipo === 'pct') return (v * 100).toFixed(1) + '%'
    return v.toLocaleString('es-CO', { maximumFractionDigits: 2 })
  }
  if (v instanceof Date) return '00/00/0000'
  return String(v)
}

// Fecha "2026-11-05" → Date para que Excel la reconozca como fecha. Los
// porcentajes llegan como 19,5 y se guardan como 0,195: así Excel, Numbers y la
// vista previa del celular muestran lo mismo.
const valorCelda = (v, tipo) => {
  if (tipo === 'fecha' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const [a, m, d] = v.slice(0, 10).split('-').map(Number)
    return new Date(Date.UTC(a, m - 1, d))
  }
  const numero = ['pesos', 'num', 'entero', 'pct'].includes(tipo) && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : v
  if (typeof numero === 'number') return tipo === 'pct' ? numero / 100 : numero
  return v ?? ''
}

/**
 * Agrega una hoja con una tabla.
 * columnas: [{ titulo, tipo: 'texto'|'pesos'|'num'|'entero'|'pct'|'fecha', ancho?, requerido?, nota?, lista? }]
 * filas: [[...]]  total: [...] (opcional)
 * encabezado: { titulo, subtitulo } (opcional; sin él, los títulos van en la fila 1)
 */
export function agregarTabla(libro, nombre, { encabezado, columnas, filas = [], total, filasVacias = 0 }, usados = libro._usadosMaissy || (libro._usadosMaissy = new Set())) {
  const hoja = libro.addWorksheet(nombreHoja(nombre, usados), {
    pageSetup: { orientation: columnas.length > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    properties: { defaultRowHeight: 18 },
  })
  let fila = 1
  if (encabezado?.titulo) {
    hoja.getCell(fila, 1).value = encabezado.titulo
    hoja.getCell(fila, 1).font = { name: 'Calibri', size: 16, bold: true, color: { argb: TINTA } }
    hoja.getRow(fila).height = 24
    fila++
    if (encabezado.subtitulo) {
      hoja.getCell(fila, 1).value = encabezado.subtitulo
      hoja.getCell(fila, 1).font = { name: 'Calibri', size: 11, color: { argb: GRIS } }
      fila++
    }
    fila++
  }
  const filaTitulos = fila
  const titulos = hoja.getRow(filaTitulos)
  columnas.forEach((c, j) => {
    const celda = titulos.getCell(j + 1)
    celda.value = c.titulo + (c.requerido ? ' *' : '')
    celda.font = { name: 'Calibri', size: 11, bold: true, color: { argb: TINTA } }
    celda.alignment = { vertical: 'middle', horizontal: ['pesos', 'num', 'entero', 'pct'].includes(c.tipo) ? 'right' : 'left', wrapText: true }
    celda.border = { top: { style: 'thin', color: { argb: TINTA } }, bottom: { style: 'medium', color: { argb: TINTA } } }
    if (c.nota) celda.note = { texts: [{ text: c.nota }] }
  })
  titulos.height = 22

  filas.forEach((f, i) => {
    const r = hoja.getRow(filaTitulos + 1 + i)
    columnas.forEach((c, j) => {
      const celda = r.getCell(j + 1)
      celda.value = valorCelda(f[j], c.tipo)
      if (FORMATOS[c.tipo]) celda.numFmt = FORMATOS[c.tipo]
      celda.font = { name: 'Calibri', size: 11, color: { argb: TINTA } }
      celda.alignment = { vertical: 'top', wrapText: c.tipo === 'texto' || !c.tipo }
      celda.border = { bottom: { style: 'hair', color: { argb: LINEA } } }
    })
  })

  // Filas en blanco con formato (plantillas para llenar).
  for (let i = 0; i < filasVacias; i++) {
    const r = hoja.getRow(filaTitulos + 1 + filas.length + i)
    columnas.forEach((c, j) => {
      const celda = r.getCell(j + 1)
      if (FORMATOS[c.tipo]) celda.numFmt = FORMATOS[c.tipo]
      celda.border = { bottom: { style: 'hair', color: { argb: LINEA } } }
    })
  }

  const ultima = filaTitulos + filas.length + filasVacias
  if (total) {
    const r = hoja.getRow(ultima + 1)
    columnas.forEach((c, j) => {
      const celda = r.getCell(j + 1)
      celda.value = valorCelda(total[j], c.tipo)
      if (FORMATOS[c.tipo]) celda.numFmt = FORMATOS[c.tipo]
      celda.font = { name: 'Calibri', size: 11, bold: true, color: { argb: TINTA } }
      celda.border = { top: { style: 'thin', color: { argb: TINTA } }, bottom: { style: 'double', color: { argb: TINTA } } }
    })
  }

  // Listas desplegables (por ejemplo Sí/No o el tipo de cuenta).
  columnas.forEach((c, j) => {
    if (!c.lista?.length) return
    const hasta = Math.max(ultima, filaTitulos + 500)
    for (let i = filaTitulos + 1; i <= hasta; i++) {
      hoja.getCell(i, j + 1).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${c.lista.join(',')}"`], showErrorMessage: true, errorTitle: 'Valor no válido', error: `Escoja: ${c.lista.join(', ')}` }
    }
  })

  // Anchos a la medida del contenido.
  columnas.forEach((c, j) => {
    const largos = [String(c.titulo).length + (c.requerido ? 2 : 0), ...filas.map(f => comoTexto(valorCelda(f[j], c.tipo), c.tipo).length)]
    if (total) largos.push(comoTexto(valorCelda(total[j], c.tipo), c.tipo).length)
    const ancho = c.ancho || Math.min(48, Math.max(10, Math.max(...largos) + 3))
    hoja.getColumn(j + 1).width = ancho
  })

  hoja.views = [{ state: 'frozen', ySplit: filaTitulos, xSplit: 0, showGridLines: false }]
  if (filas.length) hoja.autoFilter = { from: { row: filaTitulos, column: 1 }, to: { row: filaTitulos, column: columnas.length } }
  hoja.pageSetup.printTitlesRow = `${filaTitulos}:${filaTitulos}`
  hoja.headerFooter = { oddFooter: '&L&8MaissyPOS&R&8Página &P de &N' }
  return hoja
}

// Hoja de texto (instrucciones): cada elemento es una fila. { titulo } en
// grande, { subtitulo } en gris, { seccion } en negrilla, o texto normal.
export function agregarTexto(libro, nombre, lineas, ancho = 100, usados = libro._usadosMaissy || (libro._usadosMaissy = new Set())) {
  const hoja = libro.addWorksheet(nombreHoja(nombre, usados), { views: [{ showGridLines: false }] })
  hoja.getColumn(1).width = ancho
  lineas.forEach((l, i) => {
    const celda = hoja.getCell(i + 1, 1)
    const o = typeof l === 'string' ? { texto: l } : l
    celda.value = o.titulo || o.subtitulo || o.seccion || o.texto || ''
    celda.alignment = { wrapText: true, vertical: 'top' }
    celda.font = o.titulo ? { size: 16, bold: true, color: { argb: TINTA } }
      : o.subtitulo ? { size: 11, color: { argb: GRIS } }
      : o.seccion ? { size: 12, bold: true, color: { argb: TINTA } }
      : { size: 11, color: { argb: TINTA } }
    if (o.titulo) hoja.getRow(i + 1).height = 24
    else if (o.seccion) hoja.getRow(i + 1).height = 22
    else if (!celda.value) hoja.getRow(i + 1).height = 10
  })
  return hoja
}

// Informe de corrido en una sola hoja, como el PDF: indicadores arriba y debajo
// cada sección con su tabla, su total y su nota. La cuadrícula es de 7 columnas
// y cada tabla reparte las suyas según cuántas tenga. Solo líneas, sin rellenos.
const REPARTO = { 1: [7], 2: [6, 1], 3: [1, 5, 1], 4: [1, 2, 3, 1], 5: [1, 1, 1, 1, 3], 6: [1, 2, 1, 1, 1, 1], 7: [1, 1, 1, 1, 1, 1, 1] }
const CIFRAS = ['pesos', 'num', 'entero', 'pct']

export function agregarInforme(libro, nombre, { titulo, subtitulo, secciones, horizontal = false, anchos = [38, 16, 16, 16, 16, 16, 18] }, usados = libro._usadosMaissy || (libro._usadosMaissy = new Set())) {
  const hoja = libro.addWorksheet(nombreHoja(nombre, usados), {
    pageSetup: { orientation: horizontal ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 1, horizontalCentered: true, margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } },
    views: [{ showGridLines: false }],
  })
  anchos.forEach((w, j) => { hoja.getColumn(j + 1).width = w })
  let fila = 1
  const letra = (o = {}) => ({ name: 'Calibri', size: 11, color: { argb: TINTA }, ...o })
  const ponerBorde = (borde) => { for (let c = 1; c <= 7; c++) hoja.getCell(fila, c).border = borde }
  const renglones = (v, ancho) => String(v ?? '').split('\n').reduce((t, l) => t + Math.max(1, Math.ceil(l.length / ancho)), 0)
  // Escribe una fila repartiendo los valores en la cuadrícula y ajusta su alto.
  const escribir = (valores, tipos, { fuente, borde, alto = 18, tamano = 11 } = {}) => {
    const reparto = REPARTO[valores.length] || REPARTO[7]
    let c = 1, lineas = 1
    ponerBorde(borde || {})
    valores.slice(0, 7).forEach((v, j) => {
      const n = reparto[j], tipo = tipos[j], cifra = CIFRAS.includes(tipo)
      if (n > 1) hoja.mergeCells(fila, c, fila, c + n - 1)
      const celda = hoja.getCell(fila, c)
      celda.value = valorCelda(v, tipo)
      if (cifra && FORMATOS[tipo]) celda.numFmt = FORMATOS[tipo]
      celda.font = letra({ size: tamano, ...(typeof fuente === 'function' ? fuente(j) : fuente) })
      celda.alignment = { vertical: 'middle', horizontal: cifra ? 'right' : 'left', wrapText: !cifra }
      if (!cifra) lineas = Math.max(lineas, renglones(v, anchos.slice(c - 1, c - 1 + n).reduce((a, b) => a + b, 0)))
      c += n
    })
    hoja.getRow(fila).height = Math.max(alto, lineas * 15 + 4)
    fila++
  }
  const nota = (t) => {
    hoja.mergeCells(fila, 1, fila, 7)
    const celda = hoja.getCell(fila, 1)
    celda.value = t
    celda.font = letra({ size: 10, color: { argb: GRIS } })
    celda.alignment = { vertical: 'top', wrapText: true }
    hoja.getRow(fila).height = renglones(t, anchos.reduce((a, b) => a + b, 0) * 1.05) * 14 + 4
    fila++
  }

  escribir([titulo], ['texto'], { fuente: { size: 20, bold: true }, alto: 30 })
  escribir([subtitulo], ['texto'], { fuente: { size: 12, color: { argb: GRIS } }, alto: 20, borde: { bottom: { style: 'medium', color: { argb: TINTA } } } })
  fila++

  secciones.forEach(s => {
    if (s.titulo !== titulo) escribir([s.titulo], ['texto'], { fuente: { size: 14, bold: true }, alto: 24 })
    if (s.kpis?.length) {
      for (let i = 0; i < s.kpis.length; i += 3) {
        const tramo = s.kpis.slice(i, i + 3), sitios = [[1, 2], [3, 5], [6, 7]]
        tramo.forEach((k, j) => {
          const [a, b] = sitios[j]
          const conLetras = /[a-záéíóúñ]/i.test(String(k.valor ?? '')) || k.valorNumero == null
          ;[[0, k.rotulo + (k.nota ? ` (${k.nota.toLowerCase()})` : ''), { size: 10, color: { argb: GRIS } }], [1, conLetras ? k.valor : k.valorNumero, { size: 16, bold: true }]].forEach(([d, v, f]) => {
            hoja.mergeCells(fila + d, a, fila + d, b)
            const celda = hoja.getCell(fila + d, a)
            celda.value = v
            celda.font = letra(f)
            celda.alignment = { horizontal: 'left', vertical: 'middle' }
            if (d && !conLetras) celda.numFmt = String(k.valor).includes('$') ? FORMATOS.pesos : FORMATOS.num
          })
        })
        hoja.getRow(fila).height = 18
        hoja.getRow(fila + 1).height = 26
        fila += 3
      }
    }
    if (s.cascada?.length) {
      const base = Math.abs(s.cascada[0].valor) || 0
      escribir(['Concepto', '% de la venta', 'Valor'], ['texto', 'pct', 'pesos'], { fuente: { size: 10, bold: true, color: { argb: GRIS } }, borde: { bottom: { style: 'thin', color: { argb: TINTA } } } })
      s.cascada.forEach(c => {
        const fuerte = c.tipo !== 'resta'
        escribir([c.rotulo, base ? c.valor / base * 100 : null, c.valor], ['texto', 'pct', 'pesos'], { fuente: { bold: fuerte }, borde: c.tipo === 'total'
          ? { top: { style: 'thin', color: { argb: TINTA } }, bottom: { style: 'double', color: { argb: TINTA } } } : { bottom: { style: 'hair', color: { argb: LINEA } } } })
        // Los costos siempre restan: en rojo solo va un resultado negativo.
        if (!fuerte) hoja.getCell(fila - 1, 7).numFmt = '"$"#,##0;-"$"#,##0'
      })
    }
    if (s.tabla?.filas?.length) {
      const tipos = s.tabla.columnas.map(c => c.tipo || 'texto')
      escribir(s.tabla.columnas.map(c => c.titulo), tipos, { fuente: { size: 10, bold: true, color: { argb: GRIS } }, borde: { bottom: { style: 'thin', color: { argb: TINTA } } } })
      s.tabla.filas.forEach(f => escribir(f, tipos, { borde: { bottom: { style: 'hair', color: { argb: LINEA } } } }))
      if (s.tabla.total) escribir(s.tabla.total, tipos, { fuente: { bold: true }, borde: { top: { style: 'thin', color: { argb: TINTA } }, bottom: { style: 'double', color: { argb: TINTA } } } })
    }
    if (s.nota) nota(s.nota)
    fila++
  })
  hoja.headerFooter = { oddFooter: '&L&8MaissyPOS&R&8Página &P de &N' }
  return hoja
}

export async function guardarLibro(libro, archivo) {
  const buffer = await libro.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = String(archivo).replace(/[\\/?*:"<>|]/g, ' ').replace(/\s+/g, ' ').trim()
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
