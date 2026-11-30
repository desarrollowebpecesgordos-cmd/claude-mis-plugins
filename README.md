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

Si `claude` no se reconoce en ese ordenador, instala Claude Code para terminal (`npm install -g @anthropic-ai/claude-code`) o haz lo mismo desde una sesión con `/plugin` → *Marketplaces* → *Add* (`desarrollowebpecesgordos-cmd/claude-mis-plugins`) y luego instala `git-graph`.

## Actualizaciones

- Cada nueva versión que se sube a `main` llega sola a los demás ordenadores: Claude Code revisa el marketplace unos minutos después del primer mensaje de cada sesión y la nueva versión se carga con `/reload-plugins` o al siguiente arranque. En un ordenador recién instalado la actualización automática viene desactivada: el panel lo avisa con el botón **Activar actualización automática** (también se puede en `/plugin` → *Marketplaces* → `mis-plugins` → *Enable auto-update*).
- Las actualizaciones en segundo plano usan las credenciales de git guardadas en el ordenador (en Windows, Git Credential Manager), sin preguntar nada: ese ordenador tiene que haber accedido antes a GitHub con esta cuenta.
- En el panel Git Graph hay un botón **Buscar actualizaciones**; si hay una versión nueva aparece **Actualizar a vX.Y.Z**.

## Publicar una versión nueva (desde el ordenador de desarrollo)

1. Sube `version` en `git-graph/.claude-plugin/plugin.json`, en `.claude-plugin/marketplace.json` y la constante `VERSION` de `git-graph/hooks/register.tsx` (las tres iguales).
2. `git commit` y `git push` a `main`.
3. Para usarla ya en el ordenador de desarrollo: `claude plugin update git-graph@mis-plugins` y `/reload-plugins` (la app de escritorio carga la copia instalada, no la carpeta, aunque el marketplace sea de carpeta). El botón **Actualizar** del panel también lo hace.
