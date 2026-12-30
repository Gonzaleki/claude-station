# ClaudeStation

Panel local con todas las sesiones de Claude Code abiertas en esta Mac y sus subagentes. Permite leerlas y escribirles.

    npm start    # http://localhost:4747 (PORT=xxxx para cambiarlo)
    npm test

Las sesiones nuevas arrancan en la carpeta que contiene a esta (`START_DIR=/otra npm start` para cambiarla).

Requiere Node 22+ y `claude` en el PATH. No tiene dependencias.

- `server.js`: servidor HTTP, solo escucha en 127.0.0.1. Lista las sesiones con `claude agents --json`.
- `transcripts.js`: lee las conversaciones de `~/.claude/projects`. Es un formato interno de Claude Code: si algo deja de verse después de una actualización, mirar acá primero.
- `terminal.js`: escribe en la pestaña de Terminal.app de cada sesión (AppleScript). No envía mensajes si Claude espera un permiso o una respuesta, porque el Enter podría aprobarlo. Los botones de permisos salen del menú que se lee en la pestaña, y se vuelve a comprobar que sea el mismo antes de responder.
- Los archivos adjuntos se copian a la carpeta temporal del sistema (`$TMPDIR/agent-dashboard`), porque el navegador no dice dónde está el archivo original.
- `commands.js`: pide a Claude Code la lista de comandos y skills de cada carpeta, para las sugerencias del input.
- "Últimas sesiones" muestra las 20 conversaciones cerradas más recientes. Se retoman en segundo plano.
- Las sesiones creadas o retomadas desde el panel corren en segundo plano (`claude --bg`), sin ventana. "Abrir pestaña" abre una con `claude attach`; cerrarla no corta la sesión.
- El tachito de una card cierra la sesión (pide un segundo click). La conversación queda en "Últimas sesiones".
- `index.html`: toda la interfaz.
