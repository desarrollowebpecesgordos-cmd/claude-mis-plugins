import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { conAutoUpdate } from '../hooks/register'

const PANEL = {
  plugin: 'git-graph',
  component: 'Pane',
  requestId: 'git-graph',
  props: {
    title: 'Git Graph',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const SEP = '\x1f'
// Historial falso: main con un merge de la rama "feature"
const LOG = [
  ['c3', 'c2 f1', 'Ana', '12/11/2026 16:03', 'HEAD -> main, origin/main, origin/HEAD', 'Merge branch feature'],
  ['f1', 'c1', 'Luis', '11/11/2026 16:03', 'feature', 'Nueva pantalla'],
  ['c2', 'c1', 'Ana', '10/11/2026 16:03', '', 'Arreglo del login'],
  ['c1', '', 'Ana', '09/11/2026 16:03', 'tag: v1.0', 'Inicio'],
]
  .map(c => c.join(SEP))
  .join('\n')
const STATUS = '## main...origin/main [ahead 1]\n M src/changelog.txt\n?? php/api/nuevo.php\nM  CLAUDE.md\n'

const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const fallo = (stderr: string) => ({ exitCode: 128, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })

type Repo = { log?: string; status: string; ramas?: string }
type Entorno = {
  cwd: string
  // Si la carpeta de la sesion es un repo, su toplevel
  toplevel?: string
  // Contenido de cada carpeta, por ruta
  entradas?: Record<string, { name: string; kind: 'dir' | 'file' }[]>
  // Repos por ruta
  repos: Record<string, Repo>
  // Donde se dibuja la sesion (por defecto, la app de escritorio)
  superficies?: ('terminal' | 'desktop' | 'vscode' | 'mobile')[]
  // Version de git-graph publicada en GitHub (sin ella, no se puede consultar)
  publicada?: string
}

// El motor de prueba no tiene git ni disco: cada hook hace de motor.
// Devuelve el reloj y la lista de llamadas a git ("<cwd>: git ...")
function simular(on: On, ent: Entorno) {
  const reloj = mock.clock(on)
  const llamadas: string[] = []
  const aperturas: string[] = []
  on('command.register', () => ({ value: { command: 'git-graph' } }))
  on('ui.open', () => {
    aperturas.push('ui.open')
    return { value: { isPlaced: true } }
  })
  // El Claude Code que corre (lo usa el boton de actualizar)
  on('env.get', () => ({ value: 'claude.exe' }))
  // Superficies conectadas: las iniciales y las que se conectan despues
  const roster = [...(ent.superficies ?? ['desktop'])]
  on('session.surfaces', () => ({ value: [...roster] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => {
    if (!roster.includes(e.surface)) roster.push(e.surface)
    return { clientId: e.clientId }
  })
  on('session.cwd', () => ({ value: ent.cwd }))
  // El motor pasa las rutas ya resueltas al formato del sistema (C:\dev\a-app\.git)
  const comun = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/\/+$/, '')
  on('fs.list', (_, e) => ({
    value: (ent.entradas?.[comun(e.path)] ?? []).map(x => ({ name: x.name, kind: x.kind, size: 0, mtimeMs: 0, isLink: false })),
  }))
  on('fs.exists', (_, e) => ({ value: Object.keys(ent.repos).some(r => `${r}/.git` === comun(e.path)) }))
  on('process.run', (_, e) => {
    const cwd = e.init?.cwd ?? ent.cwd
    const a = e.argv.join(' ')
    llamadas.push(`${cwd}: ${a}`)
    // Consulta e instalacion de versiones del propio plugin
    if (a.startsWith('git fetch --quiet origin HEAD')) return { value: ent.publicada ? ok('') : fallo('fatal: could not read Username') }
    if (a.includes('FETCH_HEAD:.claude-plugin/marketplace.json'))
      return { value: ok(JSON.stringify({ name: 'mis-plugins', plugins: [{ name: 'git-graph', version: ent.publicada }] })) }
    if (a === 'git pull --ff-only') return { value: ok('') }
    if (/ plugin (marketplace )?update /.test(a)) return { value: ok('') }
    if (a.includes('--show-toplevel')) return { value: ent.toplevel ? ok(ent.toplevel + '\n') : fallo('fatal: not a git repository') }
    const repo = ent.repos[cwd]
    if (!repo) return { value: fallo('fatal: not a git repository') }
    if (a.includes('for-each-ref')) return { value: ok(repo.ramas ?? '') }
    if (a.includes(' log ')) return { value: ok(repo.log ?? LOG) }
    if (a.includes('rev-parse')) return { value: ok('main\n') }
    if (a.includes(' status ')) return { value: ok(repo.status) }
    return { value: ok('') }
  })
  return { reloj, llamadas, aperturas }
}

const UNO: Entorno = { cwd: '/w', toplevel: '/w', repos: { '/w': { status: STATUS } } }

test('un solo repo: sale desplegado con cambios, commit y grafo', async ($, on) => {
  const { reloj } = simular(on, UNO)
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^Repositorio$/ })).toBeTruthy()
  expect((await ui.find({ key: 'r|/w' }))?.props.label).toBe('▾ w')
  expect(await ui.find({ type: 'Text', text: /changelog\.txt/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /CAMBIOS PREPARADOS \(1\)/ })).toBeTruthy()
  // Un solo boton de commit: el de envio del campo de mensaje
  expect((await ui.find({ key: 'msg|/w|0' }))?.props.submitLabel).toBe('✓ Commit (1)')
  const svgs = await ui.findAll({ type: 'Svg' })
  expect(svgs.length).toBe(1)
  expect(svgs[0]?.props.height).toBe(96)
  // Etiquetas compactadas (el tooltip <title> conserva las refs completas)
  const src = String(svgs[0]?.props.source).replace(/<title>[\s\S]*?<\/title>/g, '')
  expect(src).toContain('main ☁')
  expect(src).not.toContain('origin/main')
  expect(src).not.toContain('origin/HEAD')
  expect(src.indexOf('Merge branch feature')).toBeLessThan(src.indexOf('main ☁'))
  // Autor, fecha y hora en cada commit, con y sin etiquetas
  expect(src.match(/· \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}</g)?.length).toBe(4)
  await ui.unmount()
})

test('mismos commits con otro formato de fecha: el grafo guardado se sustituye', async ($, on) => {
  const repo: Repo = { status: STATUS, log: LOG.replace(/ 16:03/g, '') }
  const { reloj } = simular(on, { ...UNO, repos: { '/w': repo } })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()
  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect(String((await ui.find({ type: 'Svg' }))?.props.source)).not.toContain('16:03')
  repo.log = LOG
  await ui.press({ key: 'buscar' })
  await reloj.settle()
  expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toContain('16:03')
  await ui.unmount()
})

test('VS Code: no se abre solo ni lanza git; /git-graph lo abre a mano', async ($, on) => {
  const { reloj, llamadas, aperturas } = simular(on, { ...UNO, superficies: [] })
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  await $.session.attach({ surface: 'vscode', clientId: 'vscode:default' })
  await reloj.settle()
  await reloj.advance(70000)
  await reloj.settle()
  expect(aperturas.length).toBe(0)
  expect(llamadas.length).toBe(0)

  // origin y presentation los pone el motor
  await $.command.run({ command: 'git-graph', args: '' } as Parameters<typeof $.command.run>[0])
  await reloj.settle()
  expect(aperturas.length).toBe(1)
  expect(llamadas).toContain('/w: git -c core.quotepath=off status --porcelain=v1 -b')
})

test('app de escritorio: se abre al conectarse aunque la sesion empiece sin superficie', async ($, on) => {
  const { reloj, aperturas } = simular(on, { ...UNO, superficies: [] })
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  await reloj.settle()
  expect(aperturas.length).toBe(0)
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  await reloj.settle()
  expect(aperturas.length).toBe(1)
})

test('/reload-plugins en la app de escritorio: se vuelve a abrir sin esperar a nada', async ($, on) => {
  // La app ya estaba conectada: al recargar no llega session.attach
  const { reloj, aperturas } = simular(on, { ...UNO, superficies: ['desktop'] })
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  await reloj.settle()
  expect(aperturas.length).toBe(1)
})

test('/reload-plugins en VS Code: sigue sin abrirse', async ($, on) => {
  const { reloj, aperturas } = simular(on, { ...UNO, superficies: ['vscode'] })
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  await reloj.settle()
  expect(aperturas.length).toBe(0)
})

test('actualizaciones: avisa de una version nueva, la instala y recarga', async ($, on) => {
  const { reloj, llamadas } = simular(on, { ...UNO, publicada: '9.9.9' })
  const recargas: string[] = []
  on('command.run', (_, e) => {
    recargas.push(e.command)
    return { text: '' }
  })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect((await ui.find({ key: 'actualizar' }))?.props.label).toBe('⬆ Actualizar a v9.9.9')
  await ui.press({ key: 'actualizar' })
  await reloj.settle()
  // Ordenador de desarrollo (plugin leido de su carpeta): git pull y recarga
  expect(llamadas.some(l => l.endsWith(': git pull --ff-only'))).toBe(true)
  // ...y se instala en la copia que carga Claude Code
  expect(llamadas.some(l => l.endsWith(' plugin update git-graph@mis-plugins'))).toBe(true)
  expect(recargas).toContain('reload-plugins')
  expect(await ui.find({ type: 'Text', text: /Actualizado a v9\.9\.9/ })).toBeTruthy()
  await ui.unmount()
})

test('actualizaciones: al dia o sin acceso, solo el boton de buscar', async ($, on) => {
  const { reloj } = simular(on, { ...UNO, publicada: '0.0.1' })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()
  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect(await ui.find({ key: 'actualizar' })).toBeFalsy()
  expect((await ui.find({ key: 'buscar-act' }))?.props.label).toBe('Buscar actualizaciones')
  await ui.unmount()
})

test('busqueda manual sin acceso a GitHub: muestra el error', async ($, on) => {
  const { reloj } = simular(on, UNO)
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()
  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  // En segundo plano el fallo no se ve
  expect(await ui.find({ type: 'Text', text: /could not read/ })).toBeFalsy()
  await ui.press({ key: 'buscar-act' })
  await reloj.settle()
  expect(await ui.find({ type: 'Text', text: /could not read/ })).toBeTruthy()
  await ui.unmount()
})

test('activar actualizacion automatica: solo toca este marketplace y conserva lo demas', async () => {
  type Mk = Record<string, { autoUpdate?: boolean; installLocation?: string } | undefined>
  const antes = JSON.stringify({
    'mis-plugins': { source: { source: 'github', repo: 'x/y' }, installLocation: 'C:\\m', autoUpdate: false },
    otro: { source: { source: 'github' } },
  })
  const despues = JSON.parse(conAutoUpdate(antes)) as Mk
  expect(despues['mis-plugins']?.autoUpdate).toBe(true)
  expect(despues['mis-plugins']?.installLocation).toBe('C:\\m')
  expect(despues.otro?.autoUpdate).toBeUndefined()
  // Sin este marketplace no se cambia nada
  const sin = JSON.stringify({ otro: {} })
  expect(conAutoUpdate(sin)).toBe(sin)
})

test('commit con mensaje: solo lo preparado y en la carpeta del repo', async ($, on) => {
  const { reloj, llamadas } = simular(on, UNO)
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  await ui.input({ key: 'msg|/w|0', text: 'Mi commit', kind: 'submit' })
  await reloj.settle()
  expect(llamadas).toContain('/w: git commit -m Mi commit')
  expect(llamadas).not.toContain('/w: git add -A')
  await ui.unmount()
})

test('el grafo se desplaza con los botones y se detiene al final', async ($, on) => {
  const log = Array.from({ length: 40 }, (_, i) => {
    const n = 40 - i
    return [`h${n}`, n > 1 ? `h${n - 1}` : '', 'Ana', '01/11/2026 09:05', '', `Commit ${n}`].join(SEP)
  }).join('\n')
  const { reloj } = simular(on, { ...UNO, repos: { '/w': { status: STATUS, log } } })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /de 40$/ }))?.text).toBe('1–18 de 40')
  await ui.press({ key: 'gb|/w' })
  expect((await ui.find({ type: 'Text', text: /de 40$/ }))?.text).toBe('16–33 de 40')
  const svg = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(svg).toContain('Commit 25')
  expect(svg).not.toContain('Commit 40')
  await ui.press({ key: 'gb|/w' })
  await ui.press({ key: 'gb|/w' })
  expect((await ui.find({ type: 'Text', text: /de 40$/ }))?.text).toBe('23–40 de 40')
  await ui.press({ key: 'gi|/w' })
  expect((await ui.find({ type: 'Text', text: /de 40$/ }))?.text).toBe('1–18 de 40')
  await ui.unmount()
})

test('conflictos: una sola fila con ⚠ y el commit se niega', async ($, on) => {
  const { reloj, llamadas } = simular(on, {
    ...UNO,
    repos: { '/w': { status: '## main...origin/main [ahead 1, behind 1]\nUU package.json\nM  php/api/api.php\n' } },
  })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /CONFLICTOS \(1\)/ })).toBeTruthy()
  await ui.input({ key: 'msg|/w|0', text: 'Merge', kind: 'submit' })
  await reloj.settle()
  expect(llamadas.some(t => t.includes('git commit'))).toBe(false)
  expect(llamadas.some(t => t.includes('git add -A'))).toBe(false)
  expect(await ui.find({ type: 'Text', text: /Hay archivos en conflicto/ })).toBeTruthy()
  await ui.unmount()
})

test('carpeta con varios repos: filas plegables, cada uno con su estado y su sincronizacion', async ($, on) => {
  const { reloj, llamadas } = simular(on, {
    cwd: '/dev',
    entradas: {
      '/dev': [
        { name: 'b-web', kind: 'dir' },
        { name: 'a-app', kind: 'dir' },
        { name: 'proyectos', kind: 'dir' },
        { name: 'viejo', kind: 'dir' },
        { name: 'notas', kind: 'dir' },
        { name: 'node_modules', kind: 'dir' },
        { name: 'leeme.txt', kind: 'file' },
      ],
      // Segundo nivel: proyecto/proyecto y nombres repetidos
      '/dev/proyectos': [{ name: 'c-api', kind: 'dir' }, { name: 'web', kind: 'dir' }],
      '/dev/viejo': [{ name: 'web', kind: 'dir' }],
    },
    repos: {
      '/dev/a-app': { status: '## main...origin/main\n M a.ts\n?? b.ts\n' },
      '/dev/b-web': { status: '## master...origin/master [ahead 1]\n' },
      '/dev/proyectos/c-api': { status: '## main...origin/main\n' },
      '/dev/proyectos/web': { status: '## main...origin/main\n' },
      '/dev/viejo/web': { status: '## main...origin/main\n' },
    },
  })
  await $.session.start({ cwd: '/dev', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^5 repositorios$/ })).toBeTruthy()
  // Ordenados, plegados, sin carpetas que no son repos; los anidados con su
  // nombre corto salvo que se repita
  const filas = (await ui.findAll({ type: 'Button' })).map(b => String(b.props.label)).filter(l => /^[▸▾] /.test(l))
  expect(filas).toEqual(['▸ a-app', '▸ b-web', '▸ c-api', '▸ proyectos/web', '▸ viejo/web'])
  // Plegados: ni grafo ni campo de mensaje, y no se ha leido ningun log
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(0)
  expect(await ui.find({ key: 'msg|/dev/a-app|0' })).toBeFalsy()
  expect(llamadas.some(t => t.includes(' log '))).toBe(false)
  // Estado en la fila: cambios de a-app y ↑ de b-web
  expect(await ui.find({ type: 'Text', text: /^2$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /↑1 ↓0/ })).toBeTruthy()

  // Desplegar a-app
  await ui.press({ key: 'r|/dev/a-app' })
  await reloj.settle()
  expect((await ui.find({ key: 'r|/dev/a-app' }))?.props.label).toBe('▾ a-app')
  expect(await ui.find({ key: 'msg|/dev/a-app|0' })).toBeTruthy()
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(1)
  expect(llamadas.some(t => t.startsWith('/dev/a-app:') && t.includes(' log '))).toBe(true)

  // Sincronizar b-web desde su fila, sin desplegarlo
  await ui.press({ key: 's|/dev/b-web' })
  await reloj.settle()
  expect(llamadas).toContain('/dev/b-web: git pull --no-rebase --no-edit')
  expect(llamadas).toContain('/dev/b-web: git push')
  expect(llamadas.some(t => t.startsWith('/dev/a-app:') && t.includes('git push'))).toBe(false)
  await ui.unmount()
})

test('el terminal dibuja un resumen por repositorio', async ($, on) => {
  const { reloj } = simular(on, UNO)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await reloj.settle()
  const ui = await $.ui.mount({ ...PANEL, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /1 repositorios/ })).toBeTruthy()
  await ui.unmount()
})

test('selector de ramas: cambia de rama, crea la local de una remota y avisa si esta en otro worktree', async ($, on) => {
  const ramas = [
    ['refs/heads/main', '*', '/w'],
    ['refs/heads/develop', ' ', ''],
    ['refs/heads/nsd', ' ', 'C:/repos/w-nsd'],
    ['refs/remotes/origin/HEAD', ' ', ''],
    ['refs/remotes/origin/main', ' ', ''],
    ['refs/remotes/origin/v3.1.0', ' ', ''],
  ]
    .map(r => r.join(SEP))
    .join('\n')
  const { reloj, llamadas } = simular(on, { ...UNO, repos: { '/w': { status: STATUS, ramas } } })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  await reloj.settle()

  const ui = await $.ui.mount({ ...PANEL, surface: 'desktop' })
  expect((await ui.find({ key: 'rama|/w' }))?.props.label).toBe('⎇ main ▾')
  await ui.press({ key: 'rama|/w' })
  await reloj.settle()
  expect(await ui.find({ type: 'Text', text: /CAMBIAR DE RAMA/ })).toBeTruthy()
  expect((await ui.find({ key: 'rb|/w|main' }))?.props.label).toBe('✓ main')
  expect(await ui.find({ key: 'rb|/w|origin/main' })).toBeFalsy()
  expect(await ui.find({ key: 'rb|/w|origin/HEAD' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /abierta en w-nsd/ })).toBeTruthy()

  // Rama abierta en otro worktree: no se llama a git y se explica
  await ui.press({ key: 'rb|/w|nsd' })
  await reloj.settle()
  expect(llamadas.some(t => t.includes('git switch'))).toBe(false)
  expect(await ui.find({ type: 'Text', text: /ya está abierta en otra carpeta/ })).toBeTruthy()

  // Rama local normal
  await ui.press({ key: 'rb|/w|develop' })
  await reloj.settle()
  expect(llamadas).toContain('/w: git switch develop')
  expect(await ui.find({ type: 'Text', text: /CAMBIAR DE RAMA/ })).toBeFalsy()

  // Remota sin copia local
  await ui.press({ key: 'rama|/w' })
  await reloj.settle()
  await ui.press({ key: 'rb|/w|origin/v3.1.0' })
  await reloj.settle()
  expect(llamadas).toContain('/w: git switch --track origin/v3.1.0')
  await ui.unmount()
})
