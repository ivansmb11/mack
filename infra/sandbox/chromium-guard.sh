#!/bin/sh
# Installed as chromium / google-chrome ahead of the real binaries on PATH.
# The bot's terminal runs as root, but the screen's X server runs as pn: a root Chromium can't hand it pixels
# (MIT-SHM segments are per-user) and its window stays blank on top of everything. Headless use is fine.
name=$(basename "$0")
if [ "$(id -u)" = 0 ] && [ -n "$DISPLAY" ]; then
  case " $* " in *" --headless"*) ;; *)
    echo "$name: no abras el navegador desde la terminal: corre como root y en la pantalla sale en blanco." >&2
    echo "Usa tu herramienta de navegador o computer_use con el ícono del navegador del dock." >&2
    echo "Para PDFs o capturas sin ventana sí puedes: $name --headless ..." >&2
    exit 1 ;;
  esac
fi
for dir in /usr/bin /bin /usr/lib/chromium; do
  for bin in "$dir/$name" "$dir/chromium"; do [ -x "$bin" ] && exec "$bin" "$@"; done
done
for playwright in "$(cat /etc/hermes/chromium-executable-path 2>/dev/null)" /opt/playwright/chromium-*/chrome-linux*/chrome; do
  [ -x "$playwright" ] && exec "$playwright" "$@"
done
echo "$name: no hay Chromium instalado" >&2
exit 127
