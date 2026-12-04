# Editar un DSA existente

No hay tool `dsa_update` en el MCP. El control plane expone `PATCH /api/bots/<name>` (body validado por `AgentPatchSchema`, todos los campos opcionales): `description`, `domains`, `instructions`, `model`, `color`, `avatar`.

## Receta (desde terminal)
Usa el cliente del repo, que lee `MACK_TOKEN` de `~/.mack/.env` y apunta a `http://127.0.0.1:7777`:

```js
// $TMPDIR/patch-dsa.mjs
import { readFileSync } from "node:fs";
import { apiClient, loadMackEnv } from "/Users/ivan/repos/personal/mack/dist/api-client.js";
loadMackEnv();
const api = apiClient();
const cur = (await api("GET", "/api/agents")).find(a => a.name === "<name>");
const domains = cur.domains.filter(d => !["<quitar>"].includes(d));
console.log(await api("PATCH", "/api/bots/<name>", { domains /*, description, instructions */ }));
```

## Trampas
- `instructions` REEMPLAZA el cuerpo del soul y el servidor le vuelve a pegar el contrato con Mack. Si partes de `~/.hermes/profiles/<name>/SOUL.md`, corta el texto antes de la sección del contrato (empieza con el encabezado del contrato con Mack y habla de "Necesito"); si no, el contrato queda duplicado.
- `domains` reemplaza la lista completa: lee la actual con `GET /api/agents` y filtra, no la reescribas a mano.
- Verifica después: `grep` en el `SOUL.md` del perfil y `matrix_route` con una frase de prueba.
