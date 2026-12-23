import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, Register } from 'claude-code'

import type { Actualizacion, Archivo, Cambios, Fila, Grafo, Rama, Repo, Tramo } from '../types'

const PANEL = 'git-graph'
const TITULO = 'Git Graph'
// Debe coincidir con "version" de plugin.json y de marketplace.json (se ve en el panel)
const VERSION = '0.5.6'
// Marketplace (repositorio de GitHub) del que se instala y se actualiza
const MARKETPLACE = 'mis-plugins'
const ID_PLUGIN = `git-graph@${MARKETPLACE}`
// Cada cuanto se busca una version nueva sin que nadie lo pida
const CADA_COMPROBACION = 6 * 60 * 60 * 1000
const PASO = 120
// Estado por repositorio (clave = ruta del repo). Cambiar la etiqueta `shape`
// si cambia la forma de Grafo/Fila/Cambios: descarta lo guardado por una
// version anterior, que sobrevive a una recarga.
const reposAtom = atom({ plugin: 'git-graph', key: 'repos' } as const, [], { shape: 'repos-1' })
const cambiosAtom = atom({ plugin: 'git-graph', key: 'cambiosRepo' } as const, {}, { shape: 'cambios-2' })
const grafosAtom = atom({ plugin: 'git-graph', key: 'grafosRepo' } as const, {}, { shape: 'grafos-2' })
const abiertosAtom = atom({ plugin: 'git-graph', key: 'abiertos' } as const, {})
const desdeAtom = atom({ plugin: 'git-graph', key: 'desdeRepo' } as const, {})
const limiteAtom = atom({ plugin: 'git-graph', key: 'limiteRepo' } as const, {})
const operacionAtom = atom({ plugin: 'git-graph', key: 'operacionRepo' } as const, {})
const avisoAtom = atom({ plugin: 'git-graph', key: 'avisoRepo' } as const, {})
const todasAtom = atom({ plugin: 'git-graph', key: 'todas' } as const, true)
const nCommitAtom = atom({ plugin: 'git-graph', key: 'nCommit' } as const, 0)
const selectorAtom = atom({ plugin: 'git-graph', key: 'selectorRepo' } as const, {})
const ramasAtom = atom({ plugin: 'git-graph', key: 'ramasRepo' } as const, {})
const actualizacionAtom = atom({ plugin: 'git-graph', key: 'actualizacion' } as const, { estado: 'nada' } as Actualizacion)
const autoAtom = atom({ plugin: 'git-graph', key: 'autoActualizar' } as const, 'na' as 'si' | 'no' | 'na')
// Ramas que se listan como mucho en cada grupo del selector
const MAX_RAMAS = 40


// Git sin pedir credenciales por consola (si faltan, falla en vez de colgarse)
const ENV_GIT = { GIT_TERMINAL_PROMPT: '0' }

// Lee `git status --porcelain -b`: rama, upstream, ↑/↓ y archivos
function parsearStatus(salida: string): Cambios {
  const lineas = salida.split('\n').map(l => l.replace(/\r$/, '')).filter(Boolean)
  let rama = ''
  let upstream = ''
  let adelante = 0
  let detras = 0
  const archivos: Archivo[] = []
  for (const l of lineas) {
    if (l.startsWith('## ')) {
      const cab = l.slice(3)
      const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(cab)
      rama = (m?.[1] ?? cab).replace(/^No commits yet on /, '')
      upstream = m?.[2] ?? ''
      const extra = m?.[3] ?? ''
      adelante = Number(/ahead (\d+)/.exec(extra)?.[1] ?? 0)
      detras = Number(/behind (\d+)/.exec(extra)?.[1] ?? 0)
      continue
    }
    const x = l[0] ?? ' '
    const y = l[1] ?? ' '
    let ruta = l.slice(3)
    if (ruta.includes(' -> ')) ruta = ruta.split(' -> ').pop() ?? ruta
    ruta = ruta.replace(/^"(.*)"$/, '$1')
    if (x === '?' && y === '?') {
      archivos.push({ ruta, estado: 'U', preparado: false })
      continue
    }
    // Conflicto de merge (UU, AA, DD, AU, UA, DU, UD): una sola fila
    if (CONFLICTOS.has(x + y)) {
      archivos.push({ ruta, estado: '⚠', preparado: false })
      continue
    }
    if (x !== ' ') archivos.push({ ruta, estado: x, preparado: true })
    if (y !== ' ') archivos.push({ ruta, estado: y, preparado: false })
  }
  return { rama, upstream, adelante, detras, archivos }
}

const COLOR_ESTADO: Record<string, string> = { M: '#e2b93d', A: '#73c991', U: '#73c991', D: '#f14c4c', R: '#4aa3f0', C: '#4aa3f0', '⚠': '#f14c4c' }
const CONFLICTOS = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD'])

// Paleta parecida a la del Source Control Graph de VS Code
const COLORES = ['#4aa3f0', '#f2b01e', '#c24fc2', '#2fb39b', '#e5534b', '#8b7cf6', '#6cbf4f', '#ec7f3a']
const SEP = '\x1f'

// Geometria del SVG
const FILA = 24
const CARRIL = 14
const X0 = 10
// Ancho de referencia solo para recortar textos (el SVG ocupa todo el panel)
const ANCHO = 900
// Filas visibles del grafo a la vez y salto de los botones de desplazamiento
const FILAS_VISIBLES = 18
const SALTO = 15

type Commit = { hash: string; padres: string[]; autor: string; fecha: string; refs: string[]; asunto: string }

function parsear(salida: string): Commit[] {
  return salida
    .split('\n')
    .filter(l => l.includes(SEP))
    .map(l => {
      const [hash = '', padres = '', autor = '', fecha = '', refs = '', ...resto] = l.split(SEP)
      return {
        hash,
        padres: padres.split(' ').filter(Boolean),
        autor,
        fecha,
        refs: refs ? refs.split(', ').filter(Boolean) : [],
        asunto: resto.join(SEP).replace(/\r$/, ''),
      }
    })
}

// Asigna carriles (columnas) a cada commit, en orden topologico, y calcula los
// tramos de linea de cada fila.
function calcularGrafo(commits: Commit[]): { filas: Fila[]; columnas: number } {
  const carriles: (string | null)[] = []
  // Color de cada carril, por columna
  const colores = new Map<number, number>()
  const colorDe = (i: number) => colores.get(i) ?? 0
  let siguienteColor = 0
  let maxColumnas = 1
  const filas: Fila[] = []

  const hueco = (): number => {
    const i = carriles.indexOf(null)
    return i === -1 ? carriles.length : i
  }

  for (const c of commits) {
    const antes = carriles.slice()
    let col = antes.indexOf(c.hash)
    if (col === -1) {
      col = hueco()
      carriles[col] = c.hash
      colores.set(col, siguienteColor++ % COLORES.length)
    }
    const color = colorDe(col)
    const tramos: Tramo[] = []

    // Mitad superior: carriles que llegan a este commit convergen en su punto;
    // el resto pasa de largo
    antes.forEach((h, i) => {
      if (h === null) return
      if (h === c.hash) tramos.push({ de: i, a: col, color: colorDe(i), mitad: 'arriba' })
      else tramos.push({ de: i, a: i, color: colorDe(i), mitad: 'entera' })
    })

    for (let i = 0; i < carriles.length; i++) if (carriles[i] === c.hash) carriles[i] = null

    // Mitad inferior: primer padre sigue en la misma columna
    if (c.padres[0]) {
      carriles[col] = c.padres[0]
      colores.set(col, color)
      tramos.push({ de: col, a: col, color, mitad: 'abajo' })
    }
    // Padres extra (merge): se enlazan con su carril o abren uno nuevo
    for (const p of c.padres.slice(1)) {
      let j = carriles.indexOf(p)
      if (j === -1) {
        j = hueco()
        carriles[j] = p
        colores.set(j, siguienteColor++ % COLORES.length)
      }
      tramos.push({ de: col, a: j, color: colorDe(j), mitad: 'abajo' })
    }

    while (carriles.length && carriles[carriles.length - 1] === null) carriles.pop()
    maxColumnas = Math.max(maxColumnas, antes.length, carriles.length, col + 1)

    filas.push({
      hash: c.hash,
      corto: c.hash.slice(0, 7),
      columna: col,
      color,
      esMerge: c.padres.length > 1,
      autor: c.autor,
      fecha: c.fecha,
      refs: c.refs,
      asunto: c.asunto,
      tramos,
    })
  }

  return { filas, columnas: maxColumnas }
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const recortar = (s: string, max: number) => (max <= 1 ? '' : s.length > max ? s.slice(0, max - 1) + '…' : s)

const x = (i: number) => X0 + i * CARRIL

// Caracteres del asunto cuando la fila lleva etiquetas detras
const MAX_ASUNTO_CON_REFS = 38

type Etiqueta = { nombre: string; tipo: 'local' | 'remota' | 'tag'; sincronizada: boolean }

// Compacta las refs de un commit, como VS Code: quita `origin/HEAD` y funde
// `master` + `origin/master` en una sola etiqueta "master ☁"
function simplificarRefs(refs: string[]): Etiqueta[] {
  const esRemota = (r: string) => /^(origin|upstream)\//.test(r)
  const limpias = refs.map(r => r.replace(/^HEAD -> /, '')).filter(r => r !== 'HEAD' && !/\/HEAD$/.test(r))
  const remotas = new Set(limpias.filter(r => !r.startsWith('tag: ') && esRemota(r)))
  const salida: Etiqueta[] = []
  for (const r of limpias) {
    if (r.startsWith('tag: ')) salida.push({ nombre: r.slice(5), tipo: 'tag', sincronizada: false })
    else if (!esRemota(r)) {
      const remota = [...remotas].find(rm => rm.replace(/^[^/]+\//, '') === r)
      if (remota) remotas.delete(remota)
      salida.push({ nombre: r, tipo: 'local', sincronizada: !!remota })
    }
  }
  for (const rm of remotas) salida.push({ nombre: rm, tipo: 'remota', sincronizada: false })
  return salida.map(e => ({ ...e, nombre: recortar(e.nombre, 22) }))
}

// Dibuja las filas del grafo como un SVG
function svgBloque(filas: Fila[], columnas: number): string {
  const alto = filas.length * FILA
  const tx = X0 + columnas * CARRIL + 4
  const partes: string[] = []

  filas.forEach((f, r) => {
    const y0 = r * FILA
    const ym = y0 + FILA / 2
    const y1 = y0 + FILA

    for (const t of f.tramos) {
      const col = COLORES[t.color]
      let d: string
      if (t.mitad === 'entera') d = `M${x(t.de)} ${y0}V${y1}`
      else if (t.mitad === 'arriba')
        d = t.de === t.a ? `M${x(t.de)} ${y0}V${ym}` : `M${x(t.de)} ${y0}C${x(t.de)} ${ym} ${x(t.a)} ${y0} ${x(t.a)} ${ym}`
      else d = t.de === t.a ? `M${x(t.de)} ${ym}V${y1}` : `M${x(t.de)} ${ym}C${x(t.de)} ${y1} ${x(t.a)} ${ym} ${x(t.a)} ${y1}`
      partes.push(`<path d="${d}" stroke="${col}"/>`)
    }

    const cx = x(f.columna)
    const col = COLORES[f.color]
    const esHead = f.refs.some(r => r.startsWith('HEAD'))
    if (esHead) partes.push(`<circle cx="${cx}" cy="${ym}" r="5.5" fill="none" stroke="${col}" stroke-width="2"/><circle cx="${cx}" cy="${ym}" r="2.5" fill="${col}"/>`)
    else if (f.esMerge) partes.push(`<circle cx="${cx}" cy="${ym}" r="4" class="m" stroke="${col}" stroke-width="2"/>`)
    else partes.push(`<circle cx="${cx}" cy="${ym}" r="4" fill="${col}"/>`)

    // Primero el asunto (nunca lo tapan las etiquetas); si hay etiquetas se
    // recorta para dejarles sitio detras
    const etiquetas = simplificarRefs(f.refs)
    const asunto = recortar(f.asunto, etiquetas.length ? MAX_ASUNTO_CON_REFS : 90)
    const autoria = esc(`${f.autor} · ${f.fecha}`)
    // Sin etiquetas, el autor y la fecha van seguidos al asunto (sin hueco estimado),
    // para que la hora quepa tambien en los asuntos largos
    const detras = etiquetas.length ? '' : `<tspan dx="12" class="a">${autoria}</tspan>`
    partes.push(`<text x="${tx}" y="${ym + 4}"><tspan class="${esHead ? 'sh' : 's'}">${esc(asunto)}</tspan>${detras}</text>`)
    let px = tx + Math.round(asunto.length * (esHead ? 7.4 : 7)) + 8

    // Etiquetas de ramas/tags, compactadas
    for (const et of etiquetas) {
      const texto = et.tipo === 'tag' ? `🏷 ${et.nombre}` : et.sincronizada ? `${et.nombre} ☁` : et.nombre
      const w = Math.round(texto.length * 6.4 + 12)
      const llena = et.tipo !== 'remota'
      partes.push(
        `<rect x="${px}" y="${ym - 8}" width="${w}" height="16" rx="8" fill="${col}" fill-opacity="${llena ? 0.9 : 0.25}"/>` +
          `<text x="${px + 6}" y="${ym + 4}" class="${llena ? 'rl' : 'rr'}">${esc(texto)}</text>`,
      )
      px += w + 4
    }

    // Autor, fecha y hora al final (lo que no quepa lo recorta el propio marco)
    if (etiquetas.length) partes.push(`<text x="${px + 4}" y="${ym + 4}" class="a">${autoria}</text>`)
    // Zona con tooltip (hash, fecha, autor y mensaje completo)
    partes.push(
      `<rect x="0" y="${y0}" width="100%" height="${FILA}" class="h"><title>${esc(
        `${f.corto} · ${f.autor} · ${f.fecha}\n${f.asunto}${f.refs.length ? '\n' + f.refs.join(', ') : ''}`,
      )}</title></rect>`,
    )
  })

  const estilo =
    `path{fill:none;stroke-width:2}` +
    `html,body{margin:0}text{font:13px "Segoe UI",system-ui,sans-serif}` +
    `.s{fill:#3b3f45}.sh{fill:#1f2328;font-weight:600}.a{fill:#8b949e}` +
    `.rl{fill:#fff;font-size:11px;font-weight:600}.rr{fill:#3b3f45;font-size:11px}` +
    `.m{fill:#fff}.h{fill:transparent}.h:hover{fill:rgba(127,127,127,.12)}` +
    `@media (prefers-color-scheme:dark){.s{fill:#c9d1d9}.sh{fill:#f0f6fc}.a{fill:#8b949e}.rr{fill:#c9d1d9}.m{fill:#1e1e1e}}`

  // Sin viewBox y a todo el ancho: se dibuja a tamaño real (1:1), sin escalar
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${alto}"><style>${estilo}</style>${partes.join('')}</svg>`
}

// ---------------------------------------------------------------------------
// Estado propio del modulo (se reinicia en cada recarga del mod)
// ---------------------------------------------------------------------------
const leyendoGrafo = new Set<string>()
const leyendoCambios = new Set<string>()
let iniciado = false
let colocado = false
let detectando = false
// Borrador del mensaje de commit por repo (solo en memoria; no redibuja al teclear)
const borradores = new Map<string, string>()

type Elementos = ElementTable<'desktop'>
type TipoAccion = 'commit' | 'sync' | 'preparar' | 'quitar' | 'rama'

// Lee `git for-each-ref` (refname, HEAD, worktreepath): locales primero y
// luego las remotas que no tienen copia local, sin origin/HEAD
function parsearRamas(salida: string, rutaRepo: string): Rama[] {
  const locales: Rama[] = []
  const remotas: Rama[] = []
  const propia = normalizar(rutaRepo).toLowerCase()
  for (const l of salida.split('\n')) {
    const [ref = '', head = '', wt = ''] = l.replace(/\r$/, '').split(SEP)
    if (ref.startsWith('refs/heads/')) {
      const nombre = ref.slice(11)
      const otro = wt && normalizar(wt).toLowerCase() !== propia ? normalizar(wt) : ''
      locales.push({ nombre, ref: nombre, actual: head === '*', remota: false, worktree: otro })
    } else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
      const corta = ref.slice(13)
      remotas.push({ nombre: corta.replace(/^[^/]+\//, ''), ref: corta, actual: false, remota: true, worktree: '' })
    }
  }
  const nombres = new Set(locales.map(r => r.nombre))
  const soloRemotas = remotas.filter(r => !nombres.has(r.nombre))
  const orden = (a: Rama, b: Rama) => a.nombre.localeCompare(b.nombre)
  return [...locales.sort(orden), ...soloRemotas.sort(orden)]
}

// Carpetas que nunca se miran al buscar repositorios
const IGNORAR = new Set(['node_modules', 'vendor', 'dist', 'build', '.angular', '.git'])

const normalizar = (ruta: string) => ruta.replace(/\\/g, '/').replace(/\/+$/, '')
const nombreDe = (ruta: string) => normalizar(ruta).split('/').pop() || ruta
const ponerEn = <T,>(mapa: Record<string, T>, id: string, valor: T): Record<string, T> => ({ ...mapa, [id]: valor })

// NOTA: el motor solo deja pasar `$` a funciones declaradas en el nivel
// superior del archivo; por eso todas las funciones que lo reciben van aqui.

// Subcarpetas de una carpeta (sin ocultas ni dependencias), ordenadas
async function subcarpetas($: EngineInterface, ruta: string): Promise<string[]> {
  try {
    const entradas = await $.fs.list(ruta)
    return entradas
      .filter(e => e.kind === 'dir' && !e.name.startsWith('.') && !IGNORAR.has(e.name))
      .map(e => e.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

async function esRepo($: EngineInterface, ruta: string): Promise<boolean> {
  try {
    return await $.fs.exists(`${ruta}/.git`)
  } catch {
    return false
  }
}

function anadirRepo(lista: Repo[], ruta: string, nombre: string): void {
  if (!lista.some(r => r.ruta.toLowerCase() === ruta.toLowerCase())) lista.push({ id: ruta, nombre, ruta })
}

// Busca repositorios: la carpeta de la sesion (si es un repo) y sus
// subcarpetas que tengan .git (hasta dos niveles), como VS Code
async function detectarRepos($: EngineInterface): Promise<Repo[]> {
  if (detectando) return read($, reposAtom)
  detectando = true
  try {
    const cwd = normalizar(await $.session.cwd())
    const encontrados: Repo[] = []
    try {
      const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 10000 })
      if (top.exitCode === 0 && top.stdout.trim()) {
        const r = normalizar(top.stdout.trim())
        encontrados.push({ id: r, nombre: nombreDe(r), ruta: r })
      }
    } catch {
      // git no disponible o carpeta inaccesible
    }
    // Hasta dos niveles: muchos proyectos estan como "proyecto/proyecto"
    for (const nombre of await subcarpetas($, cwd)) {
      const ruta = `${cwd}/${nombre}`
      if (await esRepo($, ruta)) {
        anadirRepo(encontrados, ruta, nombre)
        continue
      }
      for (const sub of await subcarpetas($, ruta)) {
        const rutaSub = `${ruta}/${sub}`
        if (await esRepo($, rutaSub)) anadirRepo(encontrados, rutaSub, `${nombre}/${sub}`)
      }
    }
    // Nombre corto (la carpeta del repo) salvo que dos coincidan
    const usos = new Map<string, number>()
    for (const r of encontrados) usos.set(nombreDe(r.ruta), (usos.get(nombreDe(r.ruta)) ?? 0) + 1)
    for (const r of encontrados) if ((usos.get(nombreDe(r.ruta)) ?? 0) === 1) r.nombre = nombreDe(r.ruta)
    const actual = await read($, reposAtom)
    if (JSON.stringify(actual) !== JSON.stringify(encontrados)) await update($, reposAtom, () => encontrados)
    return encontrados
  } finally {
    detectando = false
  }
}

// Lee el historial de un repo y guarda su grafo (solo si ha cambiado)
async function refrescarGrafo($: EngineInterface, repo: Repo): Promise<void> {
  if (leyendoGrafo.has(repo.id)) return
  leyendoGrafo.add(repo.id)
  try {
    const limite = (await read($, limiteAtom))[repo.id] ?? PASO
    const todas = await read($, todasAtom)
    const args = [
      'git', '-c', 'core.quotepath=off', 'log', '--topo-order', '--date=format:%d/%m/%Y %H:%M',
      '--format=%H%x1f%P%x1f%an%x1f%ad%x1f%D%x1f%s', `-n${limite}`,
    ]
    if (todas) args.push('--all')
    const log = await $.process.run(args, { cwd: repo.ruta, timeoutMs: 20000 })
    const rama = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.ruta, timeoutMs: 10000 })
    let nuevo: Grafo
    if (log.exitCode !== 0) {
      nuevo = { filas: [], columnas: 1, rama: '', error: log.stderr.trim() || 'Sin commits todavía', firma: 'error' }
    } else {
      const { filas, columnas } = calcularGrafo(parsear(log.stdout))
      // Con la version y la fecha: el grafo guardado en la sesion por una version
      // anterior del plugin se sustituye aunque los commits sean los mismos
      const firma = `${VERSION}|${todas}|${limite}|` + filas.map(f => f.hash + f.fecha + f.refs.join()).join(';')
      nuevo = { filas, columnas, rama: rama.stdout.trim(), firma }
    }
    const actual = (await read($, grafosAtom))[repo.id]
    if (!actual || actual.firma !== nuevo.firma || actual.rama !== nuevo.rama) await update($, grafosAtom, m => ponerEn(m, repo.id, nuevo))
  } catch (err) {
    await update($, grafosAtom, m => ponerEn(m, repo.id, { filas: [], columnas: 1, rama: '', error: String(err), firma: 'error' }))
  } finally {
    leyendoGrafo.delete(repo.id)
  }
}

// Lee `git status` de un repo y guarda sus cambios (solo si han cambiado)
async function refrescarCambios($: EngineInterface, repo: Repo): Promise<void> {
  if (leyendoCambios.has(repo.id)) return
  leyendoCambios.add(repo.id)
  try {
    const r = await $.process.run(['git', '-c', 'core.quotepath=off', 'status', '--porcelain=v1', '-b'], { cwd: repo.ruta, timeoutMs: 20000 })
    const nuevo: Cambios =
      r.exitCode === 0
        ? parsearStatus(r.stdout)
        : { rama: '', upstream: '', adelante: 0, detras: 0, archivos: [], error: r.stderr.trim() || 'No es un repositorio git' }
    const actual = (await read($, cambiosAtom))[repo.id]
    if (JSON.stringify(actual) !== JSON.stringify(nuevo)) await update($, cambiosAtom, m => ponerEn(m, repo.id, nuevo))
  } catch (err) {
    await update($, cambiosAtom, m => ponerEn(m, repo.id, { rama: '', upstream: '', adelante: 0, detras: 0, archivos: [], error: String(err) }))
  } finally {
    leyendoCambios.delete(repo.id)
  }
}

// ¿Esta desplegado? Sin entrada: desplegado solo si es el unico repo
function estaAbierto(abiertos: Record<string, boolean>, repos: Repo[], id: string): boolean {
  return abiertos[id] ?? repos.length === 1
}

// Estado de todos los repos (en serie para no lanzar decenas de git a la vez)
async function refrescarCambiosTodos($: EngineInterface): Promise<void> {
  for (const repo of await read($, reposAtom)) await refrescarCambios($, repo)
}

// Grafo solo de los repos desplegados
async function refrescarGrafosAbiertos($: EngineInterface): Promise<void> {
  const repos = await read($, reposAtom)
  const abiertos = await read($, abiertosAtom)
  for (const repo of repos) if (estaAbierto(abiertos, repos, repo.id)) await refrescarGrafo($, repo)
}

async function refrescarTodo($: EngineInterface): Promise<void> {
  await refrescarCambiosTodos($)
  await refrescarGrafosAbiertos($)
}

// Vuelve a buscar repositorios y refresca todo
async function arrancar($: EngineInterface): Promise<void> {
  await detectarRepos($)
  await refrescarTodo($)
}

// Boton ↻: borra el aviso de la ultima operacion (p.ej. un pull con conflictos ya resueltos) y refresca
async function limpiarYRefrescar($: EngineInterface, repo: Repo): Promise<void> {
  await update($, avisoAtom, m => ponerEn(m, repo.id, ''))
  await refrescarRepo($, repo)
}

async function refrescarRepo($: EngineInterface, repo: Repo): Promise<void> {
  await refrescarCambios($, repo)
  const repos = await read($, reposAtom)
  if (estaAbierto(await read($, abiertosAtom), repos, repo.id)) await refrescarGrafo($, repo)
}

// Despliega o pliega un repo; al desplegar lee su grafo
async function alternar($: EngineInterface, repo: Repo): Promise<void> {
  const repos = await read($, reposAtom)
  const abierto = !estaAbierto(await read($, abiertosAtom), repos, repo.id)
  await update($, abiertosAtom, m => ponerEn(m, repo.id, abierto))
  if (abierto) await refrescarGrafo($, repo)
}

// Lee las ramas de un repo para el selector
async function leerRamas($: EngineInterface, repo: Repo): Promise<void> {
  try {
    const r = await $.process.run(
      ['git', 'for-each-ref', '--format=%(refname)%1f%(HEAD)%1f%(worktreepath)', 'refs/heads', 'refs/remotes'],
      { cwd: repo.ruta, timeoutMs: 15000 },
    )
    const ramas = r.exitCode === 0 ? parsearRamas(r.stdout, repo.ruta) : []
    await update($, ramasAtom, m => ponerEn(m, repo.id, ramas))
    if (r.exitCode !== 0) await update($, avisoAtom, m => ponerEn(m, repo.id, r.stderr.trim() || 'No se pudieron leer las ramas'))
  } catch (err) {
    await update($, avisoAtom, m => ponerEn(m, repo.id, String(err)))
  }
}

// Abre o cierra el selector de ramas de un repo (al abrir, lee las ramas)
async function alternarSelector($: EngineInterface, repo: Repo): Promise<void> {
  const abierto = !(await read($, selectorAtom))[repo.id]
  await update($, selectorAtom, m => ponerEn(m, repo.id, abierto))
  if (abierto) await leerRamas($, repo)
}

// Mueve la ventana visible del grafo de un repo (scroll propio)
async function desplazar($: EngineInterface, repo: Repo, delta: number | 'inicio'): Promise<void> {
  const total = (await read($, grafosAtom))[repo.id]?.filas.length ?? 0
  const maximo = Math.max(0, total - FILAS_VISIBLES)
  await update($, desdeAtom, m => ponerEn(m, repo.id, delta === 'inicio' ? 0 : Math.min(maximo, Math.max(0, (m[repo.id] ?? 0) + delta))))
}

// Ejecuta git en un repo y devuelve el error (o '' si fue bien)
async function git($: EngineInterface, repo: Repo, args: string[], timeoutMs = 30000): Promise<string> {
  const r = await $.process.run(['git', ...args], { cwd: repo.ruta, timeoutMs, env: ENV_GIT })
  return r.exitCode === 0 ? '' : (r.stderr || r.stdout).trim() || `git ${args[0] ?? ''} ha fallado`
}

// Hace la operacion pedida en un repo y devuelve el error (o '' si fue bien)
async function hacerOperacion($: EngineInterface, repo: Repo, tipo: TipoAccion, arg: string): Promise<string> {
  if (tipo === 'preparar') return git($, repo, ['add', '--', arg])
  if (tipo === 'quitar') return git($, repo, ['restore', '--staged', '--', arg])

  if (tipo === 'rama') {
    const rama = ((await read($, ramasAtom))[repo.id] ?? []).find(r => r.ref === arg)
    if (!rama) return 'Esa rama ya no existe: vuelve a abrir el selector.'
    if (rama.actual) return ''
    // Git no deja abrir la misma rama en dos carpetas a la vez
    if (rama.worktree)
      return `La rama ${rama.nombre} ya está abierta en otra carpeta (${rama.worktree}). Ábrela allí o quita ese worktree con "git worktree remove".`
    // Remota sin copia local: se crea la local siguiendo a la remota
    const args = rama.remota ? ['switch', '--track', rama.ref] : ['switch', rama.nombre]
    const e = await git($, repo, args, 60000)
    if (e) return e
    await update($, selectorAtom, m => ponerEn(m, repo.id, false))
    await update($, desdeAtom, m => ponerEn(m, repo.id, 0))
    return ''
  }

  const c = (await read($, cambiosAtom))[repo.id]
  if (tipo === 'commit') {
    const msg = arg.trim()
    if (!msg) return 'Escribe un mensaje para el commit.'
    if (!c || c.archivos.length === 0) return 'No hay cambios para hacer commit.'
    // Nunca hacer commit con conflictos abiertos (add -A los marcaria como resueltos)
    if (c.archivos.some(a => a.estado === '⚠'))
      return 'Hay archivos en conflicto: resuélvelos y márcalos con + antes de hacer commit.'
    // Como VS Code: si no hay nada preparado, se hace commit de todo
    if (!c.archivos.some(a => a.preparado)) {
      const e1 = await git($, repo, ['add', '-A'])
      if (e1) return e1
    }
    const e2 = await git($, repo, ['commit', '-m', msg])
    if (e2) return e2
    borradores.delete(repo.id)
    await update($, nCommitAtom, n => n + 1)
    return ''
  }

  // Sincronizar: pull + push (o publicar la rama si no tiene remota)
  if (!c?.rama) return 'No hay rama activa.'
  if (!c.upstream) return git($, repo, ['push', '-u', 'origin', c.rama], 120000)
  const e1 = await git($, repo, ['pull', '--no-rebase', '--no-edit'], 120000)
  if (e1) return e1
  return git($, repo, ['push'], 120000)
}

const NOMBRE_ACCION: Record<TipoAccion, string> = {
  commit: 'Commit',
  sync: 'Sincronizar',
  preparar: 'Preparando',
  quitar: 'Preparando',
  rama: 'Cambiar de rama',
}

// Envuelve una operacion: bloquea ese repo, muestra el resultado y refresca
async function accion($: EngineInterface, repo: Repo, tipo: TipoAccion, arg: string): Promise<void> {
  if ((await read($, operacionAtom))[repo.id]) return
  const nombre = NOMBRE_ACCION[tipo]
  await update($, operacionAtom, m => ponerEn(m, repo.id, nombre))
  await update($, avisoAtom, m => ponerEn(m, repo.id, ''))
  let error = ''
  try {
    error = await hacerOperacion($, repo, tipo, arg)
  } catch (err) {
    error = String(err)
  }
  await update($, operacionAtom, m => ponerEn(m, repo.id, ''))
  await update($, avisoAtom, m => ponerEn(m, repo.id, error))
  if (!error && (tipo === 'commit' || tipo === 'sync')) $.ui.toast(`${repo.nombre} · ${nombre}: hecho`)
  if (!error && tipo === 'rama') $.ui.toast(`${repo.nombre}: ahora en ${arg.replace(/^[^/]+\//, '')}`)
  // Si falla la sincronizacion o el cambio de rama en un repo plegado, se despliega para ver el error
  if (error && (tipo === 'sync' || tipo === 'rama')) await update($, abiertosAtom, m => ponerEn(m, repo.id, true))
  await refrescarRepo($, repo)
}

// ¿La sesion se dibuja en la extension de VS Code (y no en la app de escritorio
// ni en el movil)? Alli VS Code ya trae su propio control de codigo fuente.
async function enVscode($: EngineInterface): Promise<boolean> {
  try {
    const s = await $.session.surfaces()
    return s.includes('vscode') && !s.includes('desktop') && !s.includes('mobile')
  } catch {
    return false
  }
}

// Cuantas superficies (terminal, app, VS Code, movil) dibujan ya la sesion
async function conectadas($: EngineInterface): Promise<number> {
  try {
    return (await $.session.surfaces()).length
  } catch {
    return 0
  }
}

// ---------------------------------------------------------------------------
// Actualizaciones del propio plugin
// ---------------------------------------------------------------------------

// De donde se carga el plugin: la carpeta del marketplace (un clon de git en
// ambos casos). `carpeta` = el ordenador de desarrollo lee el plugin
// directamente de su repo; `github` = instalado desde el marketplace de GitHub.
// `conocidos` = ruta de known_marketplaces.json (registro de marketplaces de Claude Code)
type Origen = { modo: 'carpeta' | 'github'; carpeta: string; conocidos?: string }
type Conocido = { installLocation?: string; source?: { source?: string }; autoUpdate?: boolean }

async function origenPlugin($: EngineInterface): Promise<Origen | null> {
  const raiz = normalizar($.plugin.root)
  const i = raiz.toLowerCase().indexOf('/plugins/cache/')
  // Leido directamente de su carpeta (dentro del repo del marketplace): git
  // funciona desde cualquier subcarpeta del repo
  if (i === -1) return { modo: 'carpeta', carpeta: raiz }
  const conocidos = `${raiz.slice(0, i)}/plugins/known_marketplaces.json`
  try {
    const m = (JSON.parse(await $.fs.read(conocidos)) as Record<string, Conocido | undefined>)[MARKETPLACE]
    if (!m?.installLocation) return null
    return { modo: m.source?.source === 'directory' ? 'carpeta' : 'github', carpeta: normalizar(m.installLocation), conocidos }
  } catch {
    return null
  }
}

// -1, 0 o 1 comparando versiones "1.2.3"
function compararVersiones(a: string, b: string): number {
  const pa = a.split('.').map(n => Number.parseInt(n, 10) || 0)
  const pb = b.split('.').map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

// Version de git-graph publicada en la rama principal del repositorio remoto
async function versionPublicada($: EngineInterface, o: Origen): Promise<string> {
  const f = await $.process.run(['git', 'fetch', '--quiet', 'origin', 'HEAD'], { cwd: o.carpeta, timeoutMs: 60000, env: ENV_GIT })
  if (f.exitCode !== 0) throw new Error(f.stderr.trim() || 'No se pudo consultar el repositorio de GitHub')
  const s = await $.process.run(['git', 'show', 'FETCH_HEAD:.claude-plugin/marketplace.json'], { cwd: o.carpeta, timeoutMs: 10000 })
  if (s.exitCode !== 0) throw new Error(s.stderr.trim() || 'No se pudo leer la versión publicada')
  const m = JSON.parse(s.stdout) as { plugins?: { name?: string; version?: string }[] }
  const v = m.plugins?.find(p => p.name === 'git-graph')?.version
  if (!v) throw new Error('El repositorio no tiene la versión de git-graph')
  return v
}

// Busca una version nueva. `manual` = lo ha pedido la persona (avisa tambien
// si esta al dia o si falla); en segundo plano los fallos no molestan.
async function buscarActualizacion($: EngineInterface, manual = false): Promise<void> {
  const actual = await read($, actualizacionAtom)
  if (actual.estado === 'buscando' || actual.estado === 'actualizando') return
  if (!manual && actual.estado === 'hecha') return
  await update($, actualizacionAtom, (): Actualizacion => ({ estado: 'buscando', version: actual.version }))
  try {
    const o = await origenPlugin($)
    if (!o) throw new Error(`No encuentro el marketplace "${MARKETPLACE}" en este ordenador.`)
    const v = await versionPublicada($, o)
    const nueva = compararVersiones(v, VERSION) > 0
    await update($, actualizacionAtom, (): Actualizacion => ({ estado: nueva ? 'nueva' : 'al-dia', version: v }))
    if (manual && !nueva) $.ui.toast(`Git Graph está al día (v${VERSION})`)
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : String(err)
    await update($, actualizacionAtom, (): Actualizacion => (manual ? { estado: 'error', mensaje } : { estado: 'nada' }))
  }
}

// Ejecuta un paso de la actualizacion y devuelve el error ('' si fue bien)
async function paso($: EngineInterface, argv: string[], cwd: string): Promise<string> {
  const r = await $.process.run(argv, { cwd, timeoutMs: 180000, env: ENV_GIT })
  return r.exitCode === 0 ? '' : (r.stderr || r.stdout).trim() || `${argv.slice(1, 3).join(' ')} ha fallado`
}

// Descarga e instala la version publicada y recarga los plugins
async function actualizarPlugin($: EngineInterface): Promise<void> {
  const antes = await read($, actualizacionAtom)
  if (antes.estado === 'actualizando') return
  await update($, actualizacionAtom, (): Actualizacion => ({ ...antes, estado: 'actualizando', mensaje: '' }))
  let error = ''
  try {
    const o = await origenPlugin($)
    if (!o) error = `No encuentro el marketplace "${MARKETPLACE}" en este ordenador.`
    else {
      // Ordenador de desarrollo: antes, traer los commits nuevos a la carpeta
      if (o.modo === 'carpeta') error = await paso($, ['git', 'pull', '--ff-only'], o.carpeta)
      // Instalar la version nueva en la copia que carga Claude Code (la app de
      // escritorio carga esa copia tambien con un marketplace de carpeta),
      // con el mismo Claude Code que esta corriendo
      const claude = (await $.env.get('CLAUDE_CODE_EXECPATH')) || 'claude'
      error =
        error ||
        (await paso($, [claude, 'plugin', 'marketplace', 'update', MARKETPLACE], o.carpeta)) ||
        (await paso($, [claude, 'plugin', 'update', ID_PLUGIN], o.carpeta))
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  if (error) {
    await update($, actualizacionAtom, (): Actualizacion => ({ ...antes, estado: 'error', mensaje: error }))
    return
  }
  const recargar = 'Escribe /reload-plugins (o reinicia Claude Code) para cargarla.'
  await update($, actualizacionAtom, (): Actualizacion => ({ estado: 'hecha', version: antes.version, mensaje: recargar }))
  $.ui.toast(`Git Graph actualizado${antes.version ? ` a v${antes.version}` : ''}`)
  // Intenta recargar ya; si la app no lo deja, queda el aviso con las instrucciones
  try {
    await $.command.run({ command: 'reload-plugins', args: '' } as Parameters<typeof $.command.run>[0])
  } catch {
    // se queda el aviso
  }
}

// known_marketplaces.json con la actualizacion automatica de este marketplace
// activada (lo mismo que hace el interruptor de /plugin → Marketplaces)
export function conAutoUpdate(json: string): string {
  const conocidos = JSON.parse(json) as Record<string, Conocido | undefined>
  const m = conocidos[MARKETPLACE]
  if (!m) return json
  return JSON.stringify({ ...conocidos, [MARKETPLACE]: { ...m, autoUpdate: true } }, null, 2)
}

// ¿Se actualiza solo este ordenador? 'na' = no aplica (ordenador de desarrollo
// o no se sabe). Manda el ajuste de settings.json; si no hay, el del registro.
async function leerAuto($: EngineInterface): Promise<'si' | 'no' | 'na'> {
  try {
    const o = await origenPlugin($)
    if (!o || o.modo !== 'github' || !o.conocidos) return 'na'
    const extra = (await $.settings.read({ key: 'extraKnownMarketplaces' })) as Record<string, Conocido | undefined> | undefined
    const enAjustes = extra?.[MARKETPLACE]?.autoUpdate
    if (enAjustes !== undefined) return enAjustes ? 'si' : 'no'
    const m = (JSON.parse(await $.fs.read(o.conocidos)) as Record<string, Conocido | undefined>)[MARKETPLACE]
    return m?.autoUpdate ? 'si' : 'no'
  } catch {
    return 'na'
  }
}

async function comprobarAuto($: EngineInterface): Promise<void> {
  const v = await leerAuto($)
  if ((await read($, autoAtom)) !== v) await update($, autoAtom, () => v)
}

// Boton: activa la actualizacion automatica en este ordenador
async function activarAuto($: EngineInterface): Promise<void> {
  try {
    const o = await origenPlugin($)
    if (!o?.conocidos) throw new Error('No encuentro el registro de marketplaces de Claude Code.')
    await $.fs.write(o.conocidos, conAutoUpdate(await $.fs.read(o.conocidos)))
    await comprobarAuto($)
    $.ui.toast(
      (await read($, autoAtom)) === 'si'
        ? 'Git Graph se actualizará solo en este ordenador'
        : `Sigue desactivada: quita "autoUpdate": false de "${MARKETPLACE}" en ~/.claude/settings.json`,
    )
  } catch (err) {
    $.ui.toast(`No se pudo activar: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// Registra el comando, arranca los temporizadores y abre el panel; se
// reintenta hasta que la app confirme que lo muestra. En VS Code solo se abre
// a mano (/git-graph): ni panel automatico ni git en segundo plano.
// Devuelve lo que ha pasado al abrir el panel (para /git-graph)
async function asegurarPanel($: EngineInterface, manual = false): Promise<string> {
  if (!manual && !iniciado && (await enVscode($))) return 'en VS Code no se abre solo'
  if (!iniciado) {
    iniciado = true
    try {
      await $.command.register({ name: 'git-graph', description: 'Abre el panel Git Graph (repositorios, commit y grafo)' })
    } catch {
      // ya registrado
    }
    void arrancar($)
    // Estado de todos los repos cada 20 s; repos nuevos y grafos cada minuto
    $.clock.every(20000, () => void refrescarCambiosTodos($))
    $.clock.every(60000, () => void arrancar($))
    // Version nueva de Git Graph: al abrir y cada pocas horas
    void buscarActualizacion($)
    void comprobarAuto($)
    $.clock.every(CADA_COMPROBACION, () => void buscarActualizacion($))
  }
  if (colocado) return 'ya estaba abierto'
  try {
    const r = await $.ui.open({ id: PANEL, title: TITULO })
    colocado = r.isPlaced
    return r.isPlaced ? 'abierto' : `la app no lo coloca todavía (${'reason' in r ? String(r.reason) : 'sin motivo'})`
  } catch (err) {
    colocado = false
    return `la app rechaza el panel: ${err instanceof Error ? err.message : String(err)}`
  }
}

// Fila de archivo: letra de estado, nombre, carpeta y boton +/-
function filaArchivo($: EngineInterface, el: Elementos, repo: Repo, a: Archivo) {
  const { Box, Text, Button } = el
  const partes = a.ruta.split('/')
  const nombre = partes.pop() ?? a.ruta
  const carpeta = partes.join('/')
  const clave = `${repo.id}|${a.preparado ? 'p' : 'n'}|${a.ruta}`
  return (
    <Box key={clave} flexDirection="row" gap={1}>
      <Text mono weight="bold" color={COLOR_ESTADO[a.estado] ?? '#8b949e'}>
        {a.estado}
      </Text>
      <Text wrap="truncate-end">
        {nombre} <Text dimColor size="footnote">{carpeta}</Text>
      </Text>
      <Button
        key={`b|${clave}`}
        label={a.preparado ? '−' : '+'}
        plain
        dimColor
        onPress={() => accion($, repo, a.preparado ? 'quitar' : 'preparar', a.ruta)}
      />
    </Box>
  )
}

// Lo que se lee una vez por dibujo y se reparte entre los repos
type Datos = {
  cambios: Record<string, Cambios>
  grafos: Record<string, Grafo>
  desdes: Record<string, number>
  limites: Record<string, number>
  operaciones: Record<string, string>
  avisos: Record<string, string>
  todas: boolean
  nCommit: number
  selectores: Record<string, boolean>
  ramas: Record<string, Rama[]>
}

// Lista de ramas de un repo: pulsar una cambia a ella (git switch)
function selectorRamas($: EngineInterface, el: Elementos, repo: Repo, d: Datos) {
  const { Box, Text, Button } = el
  const ramas = d.ramas[repo.id]
  const op = d.operaciones[repo.id] ?? ''
  const pendientes = d.cambios[repo.id]?.archivos.length ?? 0
  const locales = (ramas ?? []).filter(r => !r.remota)
  const remotas = (ramas ?? []).filter(r => r.remota)
  const boton = (r: Rama) => (
    <Box key={`rm|${repo.id}|${r.ref}`} flexDirection="row" gap={1} alignItems="center">
      <Button
        key={`rb|${repo.id}|${r.ref}`}
        plain
        dimColor={!!r.worktree}
        label={`${r.actual ? '✓' : '⎇'} ${r.remota ? r.ref : r.nombre}`}
        onPress={() => (r.actual ? alternarSelector($, repo) : accion($, repo, 'rama', r.ref))}
      />
      {r.actual ? (
        <Text dimColor size="footnote">
          actual
        </Text>
      ) : null}
      {r.worktree ? (
        <Text dimColor size="footnote" wrap="truncate-end">
          abierta en {nombreDe(r.worktree)}
        </Text>
      ) : null}
    </Box>
  )
  return (
    <Box key={`sel|${repo.id}`} flexDirection="column" paddingLeft={2}>
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text dimColor size="footnote" weight="semibold">
          {op === 'Cambiar de rama' ? 'CAMBIANDO DE RAMA…' : 'CAMBIAR DE RAMA'}
        </Text>
        <Button key={`selx|${repo.id}`} plain dimColor label="✕" onPress={() => alternarSelector($, repo)} />
      </Box>
      {pendientes > 0 ? (
        <Text color="#e2b93d" size="footnote" wrap="wrap">
          Tienes {pendientes} cambios sin commitear: git los lleva a la otra rama, o no deja cambiar si chocan.
        </Text>
      ) : null}
      {!ramas ? <Text dimColor>Leyendo ramas…</Text> : null}
      {locales.slice(0, MAX_RAMAS).map(boton)}
      {remotas.length ? (
        <Text dimColor size="footnote">
          SOLO EN REMOTO ({remotas.length})
        </Text>
      ) : null}
      {remotas.slice(0, MAX_RAMAS).map(boton)}
      {locales.length > MAX_RAMAS || remotas.length > MAX_RAMAS ? (
        <Text dimColor size="footnote">
          Se muestran las {MAX_RAMAS} primeras de cada grupo.
        </Text>
      ) : null}
    </Box>
  )
}

// Fila de cabecera de un repo: plegar/desplegar, rama, cambios, ↑/↓ y botones
function cabeceraRepo($: EngineInterface, el: Elementos, repo: Repo, abierto: boolean, d: Datos) {
  const { Box, Text, Button } = el
  const c = d.cambios[repo.id]
  const op = d.operaciones[repo.id] ?? ''
  const n = c?.archivos.length ?? 0
  const conflictos = c?.archivos.some(a => a.estado === '⚠') ?? false
  return (
    <Box key={`cab|${repo.id}`} flexDirection="row" gap={1} alignItems="center">
      <Button key={`r|${repo.id}`} plain label={`${abierto ? '▾' : '▸'} ${repo.nombre}`} onPress={() => alternar($, repo)} />
      {c?.rama ? (
        <Button
          key={`rama|${repo.id}`}
          plain
          dimColor
          label={`⎇ ${c.rama} ${d.selectores[repo.id] ? '▴' : '▾'}`}
          onPress={() => alternarSelector($, repo)}
        />
      ) : null}
      {n > 0 ? (
        <Text color={conflictos ? '#f14c4c' : '#e2b93d'} size="footnote" weight="semibold">
          {conflictos ? '⚠ ' : ''}
          {n}
        </Text>
      ) : null}
      {c?.upstream && (c.adelante || c.detras) ? (
        <Text dimColor size="footnote" tabular>
          ↑{c.adelante} ↓{c.detras}
        </Text>
      ) : null}
      {c?.error ? (
        <Text color="#f14c4c" size="footnote">
          error
        </Text>
      ) : null}
      <Button
        key={`s|${repo.id}`}
        plain
        dimColor={op !== 'Sincronizar'}
        label={op === 'Sincronizar' ? '⇅…' : c?.rama && !c.upstream ? '⇡' : '⇅'}
        onPress={() => accion($, repo, 'sync', '')}
      />
      <Button key={`f|${repo.id}`} plain dimColor label="↻" onPress={() => void limpiarYRefrescar($, repo)} />
    </Box>
  )
}

// Contenido de un repo desplegado: commit, cambios y grafo
function cuerpoRepo($: EngineInterface, el: Elementos, repo: Repo, d: Datos) {
  const { Box, Text, Button, Svg, Input } = el
  const c = d.cambios[repo.id]
  const g = d.grafos[repo.id]
  const op = d.operaciones[repo.id] ?? ''
  const aviso = d.avisos[repo.id] ?? ''
  const limite = d.limites[repo.id] ?? PASO
  const preparados = c?.archivos.filter(a => a.preparado) ?? []
  const enConflicto = c?.archivos.filter(a => a.estado === '⚠') ?? []
  const sinPreparar = c?.archivos.filter(a => !a.preparado && a.estado !== '⚠') ?? []
  const total = g?.filas.length ?? 0
  const desde = Math.min(d.desdes[repo.id] ?? 0, Math.max(0, total - FILAS_VISIBLES))
  const visibles = g ? g.filas.slice(desde, desde + FILAS_VISIBLES) : []
  const alFinal = desde + visibles.length >= total
  const filasConflicto = enConflicto.map(a => filaArchivo($, el, repo, a))
  const filasPreparadas = preparados.map(a => filaArchivo($, el, repo, a))
  const filasSinPreparar = sinPreparar.map(a => filaArchivo($, el, repo, a))

  return (
    <Box key={`cuerpo|${repo.id}`} flexDirection="column" gap={1} paddingLeft={2}>
      <Input
        key={`msg|${repo.id}|${d.nCommit}`}
        placeholder={`Mensaje para ${repo.nombre} (Enter para hacer commit)`}
        value={borradores.get(repo.id) ?? ''}
        rows={2}
        // La app dibuja este texto como el boton de envio del campo: es el unico boton de commit
        submitLabel={op === 'Commit' ? 'Haciendo commit…' : preparados.length ? `✓ Commit (${preparados.length})` : '✓ Commit'}
        onInput={v => {
          borradores.set(repo.id, v)
        }}
        onSubmit={v => accion($, repo, 'commit', v)}
      />
      {aviso ? (
        <Text color="red" wrap="wrap">
          {aviso}
        </Text>
      ) : null}
      {c?.error ? <Text color="red">{c.error}</Text> : null}
      {filasConflicto.length > 0 ? (
        <Box flexDirection="column">
          <Text color="#f14c4c" size="footnote" weight="semibold">
            CONFLICTOS ({filasConflicto.length}) · resuélvelos y pulsa + para marcarlos
          </Text>
          {filasConflicto}
        </Box>
      ) : null}
      {filasPreparadas.length > 0 ? (
        <Box flexDirection="column">
          <Text dimColor size="footnote">
            CAMBIOS PREPARADOS ({filasPreparadas.length})
          </Text>
          {filasPreparadas}
        </Box>
      ) : null}
      {filasSinPreparar.length > 0 ? (
        <Box flexDirection="column">
          <Text dimColor size="footnote">
            CAMBIOS ({filasSinPreparar.length})
          </Text>
          {filasSinPreparar}
        </Box>
      ) : null}
      {c && c.archivos.length === 0 && !c.error ? <Text dimColor>No hay cambios pendientes.</Text> : null}

      <Box flexDirection="row" gap={1} alignItems="center">
        <Text dimColor size="footnote">
          GRAFO · {g ? `${total} commits` : 'cargando…'}
        </Text>
        <Button
          key={`todas|${repo.id}`}
          plain
          dimColor
          label={d.todas ? 'Solo rama actual' : 'Todas las ramas'}
          onPress={async () => {
            await update($, todasAtom, v => !v)
            await update($, desdeAtom, () => ({}))
            await refrescarGrafosAbiertos($)
          }}
        />
      </Box>
      {g?.error ? <Text color="red">{g.error}</Text> : null}
      {visibles.length ? (
        <Svg
          source={svgBloque(visibles, g?.columnas ?? 1)}
          alt={`${repo.nombre}: commits ${desde + 1} a ${desde + visibles.length}`}
          height={visibles.length * FILA}
          isInteractive
        />
      ) : null}
      {total > FILAS_VISIBLES ? (
        <Box flexDirection="row" gap={1} alignItems="center">
          <Button key={`gi|${repo.id}`} label="⤒" dimColor={desde === 0} onPress={() => desplazar($, repo, 'inicio')} />
          <Button key={`ga|${repo.id}`} label="▲ Más recientes" dimColor={desde === 0} onPress={() => desplazar($, repo, -SALTO)} />
          <Button key={`gb|${repo.id}`} label="▼ Más antiguos" dimColor={alFinal} onPress={() => desplazar($, repo, SALTO)} />
          <Text dimColor size="footnote" tabular>
            {desde + 1}–{desde + visibles.length} de {total}
          </Text>
        </Box>
      ) : null}
      {g && alFinal && g.filas.length >= limite ? (
        <Button
          key={`mas|${repo.id}`}
          label={`Cargar ${PASO} más`}
          dimColor
          onPress={async () => {
            await update($, limiteAtom, m => ponerEn(m, repo.id, (m[repo.id] ?? PASO) + PASO))
            await refrescarGrafo($, repo)
          }}
        />
      ) : null}
    </Box>
  )
}

// Linea de version: boton para buscar actualizaciones y, si hay una nueva, para instalarla
function lineaVersion($: EngineInterface, el: Elementos, a: Actualizacion, auto: 'si' | 'no' | 'na') {
  const { Box, Text, Button } = el
  const nueva = a.estado === 'nueva' || (a.estado === 'error' && !!a.version && compararVersiones(a.version, VERSION) > 0)
  return (
    <Box key="version" flexDirection="column">
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text dimColor size="caption">
          Git Graph v{VERSION}
        </Text>
        {nueva || a.estado === 'actualizando' ? (
          <Button
            key="actualizar"
            label={a.estado === 'actualizando' ? 'Actualizando…' : `⬆ Actualizar a v${a.version ?? ''}`}
            onPress={() => actualizarPlugin($)}
          />
        ) : a.estado === 'hecha' ? (
          <Text color="#73c991" size="footnote">
            ✓ Actualizado{a.version ? ` a v${a.version}` : ''}
          </Text>
        ) : (
          <Button
            key="buscar-act"
            plain
            dimColor
            label={a.estado === 'buscando' ? 'Buscando actualizaciones…' : 'Buscar actualizaciones'}
            onPress={() => buscarActualizacion($, true)}
          />
        )}
      </Box>
      {a.estado === 'error' && a.mensaje ? (
        <Text color="red" size="footnote" wrap="wrap">
          {a.mensaje}
        </Text>
      ) : null}
      {a.estado === 'hecha' && a.mensaje ? (
        <Text dimColor size="footnote" wrap="wrap">
          {a.mensaje}
        </Text>
      ) : null}
      {auto === 'no' ? (
        <Box flexDirection="row" gap={1} alignItems="center">
          <Text color="#e2b93d" size="footnote">
            Este ordenador no se actualiza solo.
          </Text>
          <Button key="auto" plain label="Activar actualización automática" onPress={() => activarAuto($)} />
        </Box>
      ) : null}
    </Box>
  )
}

// Panel completo para escritorio / VS Code / movil
async function dibujarPanel($: EngineInterface, el: Elementos) {
  const { Box, Text, Button } = el
  const repos = await read($, reposAtom)
  const actualizacion = await read($, actualizacionAtom)
  const abiertos = await read($, abiertosAtom)
  const d: Datos = {
    cambios: await read($, cambiosAtom),
    grafos: await read($, grafosAtom),
    desdes: await read($, desdeAtom),
    limites: await read($, limiteAtom),
    operaciones: await read($, operacionAtom),
    avisos: await read($, avisoAtom),
    todas: await read($, todasAtom),
    nCommit: await read($, nCommitAtom),
    selectores: await read($, selectorAtom),
    ramas: await read($, ramasAtom),
  }
  const pendientes = repos.filter(r => (d.cambios[r.id]?.archivos.length ?? 0) > 0).length

  const filas = repos.flatMap(repo => {
    const abierto = estaAbierto(abiertos, repos, repo.id)
    const cab = cabeceraRepo($, el, repo, abierto, d)
    const sel = d.selectores[repo.id] ? [selectorRamas($, el, repo, d)] : []
    return abierto ? [cab, ...sel, cuerpoRepo($, el, repo, d)] : [cab, ...sel]
  })

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text weight="semibold">{repos.length === 1 ? 'Repositorio' : `${repos.length} repositorios`}</Text>
        {repos.length > 1 && pendientes > 0 ? (
          <Text dimColor size="footnote">
            · {pendientes} con cambios
          </Text>
        ) : null}
        <Button key="buscar" plain dimColor label="↻ Buscar repos" onPress={() => arrancar($)} />
      </Box>
      {lineaVersion($, el, actualizacion, await read($, autoAtom))}
      {repos.length === 0 ? <Text dimColor>No hay repositorios git en esta carpeta ni en sus subcarpetas.</Text> : null}
      {filas}
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Terminal: abrir ya. Sin superficie (la app de escritorio y VS Code
    // arrancan asi): si ya hay alguna conectada (p. ej. tras /reload-plugins)
    // se decide con ella; si no, se espera a que se conecte (session.attach)
    if (e.surface && e.surface !== 'vscode') void asegurarPanel($)
    else if (!e.surface && (await conectadas($)) > 0) void asegurarPanel($)
    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    if (e.surface === 'vscode') return r
    colocado = false
    void asegurarPanel($)
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    void asegurarPanel($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'git-graph' }, async $ => {
    colocado = false
    const estado = await asegurarPanel($, true)
    void arrancar($)
    const donde = (await $.session.surfaces().catch(() => [] as const)).join(', ') || 'ninguna'
    return { text: `Git Graph v${VERSION}: ${estado}. Superficies: ${donde}.` }
  })

  // Tras un comando git o una edicion de Claude, refrescar
  on('tool.call', async ($, e, next) => {
    const res = await next(e)
    // Panel sin arrancar (p. ej. en VS Code): no lanzar git
    if (!iniciado) return res
    const cmd =(e as { command?: unknown }).command
    if (typeof cmd === 'string' && /\bgit\b/.test(cmd)) void refrescarTodo($)
    else if ('file_path' in e) void refrescarCambiosTodos($)
    return res
  }).catch(($, e, next) => next(e))


  on('ui.render', { component: 'Pane', requestId: PANEL }, async ($, e) => {
    if (e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile') {
      const el = $.ui.resolve(e) as Elementos
      try {
        return await dibujarPanel($, el)
      } catch (err) {
        // Mejor un aviso que un panel en blanco
        const { Text } = el
        return <Text color="red" wrap="wrap">{`Git Graph v${VERSION} no se ha podido dibujar: ${err instanceof Error ? err.message : String(err)}`}</Text>
      }
    }

    // Terminal: un resumen por repositorio
    const { Box, Text } = $.ui.resolve(e)
    const repos = await read($, reposAtom)
    const cambios = await read($, cambiosAtom)
    return (
      <Box flexDirection="column">
        <Text bold>{`${repos.length} repositorios`}</Text>
        {repos.map(r => {
          const c = cambios[r.id]
          return (
            <Text wrap="truncate">
              {r.nombre} <Text dimColor>⎇ {c?.rama ?? '?'}</Text>
              {c && c.archivos.length ? <Text color="yellow">{` ${c.archivos.length}`}</Text> : null}
              {c?.upstream && (c.adelante || c.detras) ? <Text dimColor>{` ↑${c.adelante} ↓${c.detras}`}</Text> : null}
            </Text>
          )
        })}
      </Box>
    )
  })
}
