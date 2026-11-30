# mis-plugins

Marketplace privado de plugins para Claude Code.

| Plugin | Qué hace |
| --- | --- |
| `git-graph` | Panel Git estilo VS Code: varios repositorios plegables, commit, sincronizar, cambiar de rama y grafo de commits |

## Instalar en un ordenador nuevo (una sola vez)

Hace falta git con acceso a GitHub (la cuenta que tiene este repositorio).

```powershell
claude plugin marketplace add desarrollowebpecesgordos-cmd/claude-mis-plugins
```

```powershell
claude plugin install git-graph@mis-plugins
```

Después, reinicia Claude Code (o ejecuta `/reload-plugins` en una sesión abierta).

## Actualizaciones

- Cada nueva versión que se sube a `main` llega sola a los demás ordenadores al arrancar Claude Code.
- En el panel Git Graph hay un botón **Buscar actualizaciones**; si hay una versión nueva aparece **Actualizar a vX.Y.Z**.

## Publicar una versión nueva (desde el ordenador de desarrollo)

1. Sube `version` en `plugins/git-graph/.claude-plugin/plugin.json`, en `.claude-plugin/marketplace.json` y la constante `VERSION` de `plugins/git-graph/hooks/register.tsx` (las tres iguales).
2. `git commit` y `git push` a `main`.
