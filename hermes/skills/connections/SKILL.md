---
name: mack-connections
description: Conectar apps (Linear, Notion, Asana, Atlassian, Figma, GitLab, Airtable… o cualquier servidor MCP remoto) a un bot con OAuth. Úsala cuando Iván pida "conecta X a <bot>", "que <bot> pueda leer mi Notion", o cuando un bot diga que le falta acceso a una app.
version: 1.0.0
metadata:
  hermes:
    tags: [mack, mcp, oauth, connections]
    related_skills: [mack-dsa, mack-triggers]
---

# Conexiones MCP con OAuth

Cada bot tiene sus propias conexiones. El permiso OAuth lo maneja Hermes:
- Usa PKCE y registro dinámico, y renueva los tokens solo.
- Los tokens se guardan en el perfil del bot con permisos 0600, y el modelo nunca los ve.

Iván da el permiso en su navegador y el proveedor lo regresa a Mack. Cuando aprueba, Mack recarga a los bots en unos segundos.

Las tools `connection_*` son diferidas: carga su schema con `tool_describe` y llámalas con `tool_call`.

## Procedimiento
1. Elige el bot que va a usar la app: el dueño del dominio. No conectes todo a todos; cada conexión es acceso a datos de Iván.
2. Busca la app en `connection_catalog`.
   - Si está, usa su `name` y su `url`.
   - Si no está, pídele a Iván la URL del servidor MCP remoto (https). Las apps serias la publican en su documentación como "MCP server".
3. Agrégala con `connection_add` (`auth: oauth` salvo que el catálogo diga `none`). Si ya existe, no la dupliques: ve al paso 4.
4. Llama `connection_connect` y dale a Iván el `authorizationUrl` en un mensaje corto: "Abre esto y aprueba el acceso de <bot> a <app>". El link vence en unos 5 minutos; si vence, genera otro.
5. Cuando Iván diga que ya aprobó, revisa `connection_list`: `connected: true`. Espera unos segundos a que recarguen los bots y pídele al bot una prueba corta con `matrix_dispatch` ("lista 3 cosas de <app>").

## Apps sin registro dinámico (Google, GitHub, Slack)
Piden un cliente OAuth propio. Si `connection_connect` falla con un error de registro o de `client_id`, explícale a Iván que hay que crear una app OAuth en la consola del proveedor. El redirect URI es el de Mack: `<appUrl>/oauth/mcp/callback/<nombre>`. Ofrécete a guiarlo paso por paso; no inventes un `client_id`.

## Riesgo con terminal
Las tools de archivos de Hermes no dejan leer `mcp-tokens/`, pero la terminal sí puede hacer `cat`. Antes de conectar una app con datos sensibles (correo, docs, finanzas) a un bot que tiene encendida la `terminal`, díselo a Iván en una línea y propón apagarle la terminal a ese bot si no la necesita.

## Quitar acceso
"Que <bot> ya no vea X": `connection_remove`. Borra la conexión y sus tokens. Si Iván quiere cortar también del lado del proveedor, dile dónde revocar el acceso en la app.
