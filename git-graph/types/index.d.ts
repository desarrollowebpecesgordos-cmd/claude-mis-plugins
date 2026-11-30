// Un tramo de linea del grafo dentro de una fila: de la columna `de` (arriba
// o en el punto) a la columna `a` (abajo o en el punto), con su color.
export type Tramo = { de: number; a: number; color: number; mitad: 'arriba' | 'abajo' | 'entera' }

export type Fila = {
  hash: string
  corto: string
  columna: number
  color: number
  esMerge: boolean
  autor: string
  fecha: string
  refs: string[]
  asunto: string
  tramos: Tramo[]
}

export type Grafo = {
  filas: Fila[]
  columnas: number
  rama: string
  error?: string
  firma: string
}

export type Archivo = { ruta: string; estado: string; preparado: boolean }

export type Cambios = {
  rama: string
  upstream: string
  adelante: number
  detras: number
  archivos: Archivo[]
  error?: string
}

// Un repositorio git detectado en la carpeta de la sesion (id = ruta)
export type Repo = { id: string; nombre: string; ruta: string }

// Una rama para el selector: local, o remota sin copia local (`ref` = origin/x).
// `worktree` = carpeta de otro worktree que ya la tiene abierta ('' = ninguno)
export type Rama = { nombre: string; ref: string; actual: boolean; remota: boolean; worktree: string }

// Estado de la comprobacion de nuevas versiones del propio plugin
export type Actualizacion = {
  estado: 'nada' | 'buscando' | 'al-dia' | 'nueva' | 'actualizando' | 'hecha' | 'error'
  // Version publicada en el repositorio (cuando se conoce)
  version?: string
  // Error o instrucciones a mostrar
  mensaje?: string
}

declare module 'claude-code' {
  interface PluginState {
    'git-graph': {
      // Repositorios detectados (la carpeta de la sesion y sus subcarpetas)
      repos: Shaped<Repo[]>
      // Todo lo demas va por repositorio, con la ruta como clave
      cambiosRepo: Shaped<Record<string, Cambios>>
      grafosRepo: Shaped<Record<string, Grafo>>
      // Desplegado/plegado (sin entrada: desplegado solo si hay un unico repo)
      abiertos: Record<string, boolean>
      // Primera fila visible del grafo (scroll propio)
      desdeRepo: Record<string, number>
      limiteRepo: Record<string, number>
      // Operacion en curso ('' = ninguna) y ultimo resultado
      operacionRepo: Record<string, string>
      avisoRepo: Record<string, string>
      // Sube tras cada commit para vaciar el campo de mensaje
      nCommit: number
      todas: boolean
      // Selector de ramas: abierto por repo y ramas leidas al abrirlo
      selectorRepo: Record<string, boolean>
      ramasRepo: Record<string, Rama[]>
      // Comprobacion de nuevas versiones de Git Graph
      actualizacion: Actualizacion
      // ¿Este ordenador se actualiza solo? ('na' = no aplica)
      autoActualizar: 'si' | 'no' | 'na'
    }
  }
}
