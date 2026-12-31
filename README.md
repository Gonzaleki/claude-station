# ClaudeStation

Panel local con todas las sesiones de Claude Code abiertas en esta Mac y sus subagentes. Permite leerlas y escribirles.

## Primer uso

Requiere una Mac, Node 22+ y [Claude Code](https://claude.com/claude-code). No tiene dependencias, así que no hace falta `npm install`.

1. Iniciar sesión en Claude Code, si todavía no lo hiciste: `claude auth login`.
2. Clonar y arrancar:

       git clone https://github.com/Gonzaleki/claude-station.git
       cd claude-station
       npm start

3. Abrir http://localhost:4747 (`PORT=xxxx npm start` para cambiarlo), preferentemente en Chrome.
4. Aceptar el permiso de macOS para controlar Terminal: se usa para leer y escribir en las sesiones abiertas en pestañas.

ClaudeStation no tiene usuarios ni pide credenciales: usa la cuenta con la que iniciaste sesión en Claude Code. Si falta instalarlo o iniciar sesión, el panel lo avisa.

"Nueva sesión" deja elegir la carpeta y escribir el primer mensaje. Ofrece la carpeta que contiene a esta (`START_DIR=/otra npm start` para cambiarla) y los repos y worktrees que hay en ella. La primera vez en una carpeta, Claude Code pide confiar en ella: corré `claude` ahí y aceptá el aviso.

## Cómo funciona

Los tests se corren con `npm test`.

- `server.js`: servidor HTTP, solo escucha en 127.0.0.1. Lista las sesiones con `claude agents --json`.
- `transcripts.js`: lee las conversaciones de `~/.claude/projects`. Es un formato interno de Claude Code: si algo deja de verse después de una actualización, mirar acá primero.
- `terminal.js`: escribe en la pestaña de Terminal.app de cada sesión (AppleScript). No envía mensajes si Claude espera un permiso o una respuesta, porque el Enter podría aprobarlo. Los permisos, las preguntas y los planes se responden con botones que salen del menú que Claude muestra, y se vuelve a comprobar que sea el mismo antes de responder. Si la sesión no tiene pestaña, usa una terminal oculta.
- `screen.js`: reconstruye lo que se ve en esa terminal oculta, con colores. Los paneles propios de Claude Code (`/config`, `/mcp`, `/resume`…) se muestran así en el panel izquierdo y se manejan con el teclado. En sesiones con pestaña no: Terminal.app agrega un Enter a todo lo que se escribe desde afuera.
- Los archivos adjuntos se copian a la carpeta temporal del sistema (`$TMPDIR/agent-dashboard`), porque el navegador no dice dónde está el archivo original.
- `branches.js`: el mapa de Branches de la barra lateral. Compara cada worktree, y el checkout principal si no está en main, contra el main remoto, y marca los archivos que tocan más de uno. Solo lee; "Actualizar" hace `git fetch` de main.
- `pulls.js`: el link al PR de la branch de cada sesión y, si está abierto, su CI, conflictos y review. El panel avisa cuando el CI falla o termina. "CI ok" cuenta solo los checks que corrieron: el tooltip dice cuántos. Usa [`gh`](https://cli.github.com) con la cuenta que tenga logueada; sin `gh`, el link no aparece.
- `mcp.js`: el panel de MCPs de la barra lateral. Muestra los que ven las sesiones de la carpeta de arranque, con los caídos primero. "Conectar" termina en el navegador; los configurados en esta Mac abren además una pestaña de Terminal. Los de claude.ai se desconectan solo desde claude.ai.
- `markdown.js`: dibuja el Markdown de las conversaciones (tablas, listas, títulos, código). Corre en la página y escapa todo el texto.
- `commands.js`: pide a Claude Code la lista de comandos y skills de cada carpeta, para las sugerencias del input.
- Las tabs de arriba filtran por repo: hay una por cada repo con sesiones abiertas, y se pone ámbar si alguna te necesita. Las sesiones fuera de un repo solo están en "Todos".
- "Últimas sesiones" muestra las 20 conversaciones cerradas más recientes. Se retoman en segundo plano.
- Las sesiones creadas o retomadas desde el panel corren en segundo plano (`claude --bg`), sin ventana. "Abrir pestaña" abre una con `claude attach`; cerrarla no corta la sesión.
- El tachito de una card cierra la sesión (pide un segundo click). La conversación queda en "Últimas sesiones".
- El micrófono del input usa el reconocimiento de voz de Chrome, siempre en la Mac (`processLocally`): el audio no sale de la máquina. La primera vez Chrome descarga el idioma.
- El botón ◐ de la barra lateral cambia el tema de todo el panel. Para sumar uno: un bloque `[data-theme=…]` con sus colores y su nombre en `THEMES`, en `index.html`.
- Las sesiones se ven en un tablero con una columna por estado: te necesitan, pensando y terminaron.
- `fonts/`: la tipografía del panel (Geist), con su licencia OFL. La sirve `server.js`: el panel no pide nada a internet.
- `index.html`: toda la interfaz.
