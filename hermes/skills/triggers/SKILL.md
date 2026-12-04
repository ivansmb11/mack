---
name: mack-triggers
description: Hacer que un bot despierte con eventos de fuera (GitHub, webhooks de Zapier/Make/IFTTT, alertas, formularios). Úsala cuando Iván pida "avísame cuando…", "que X reaccione cuando llegue…", "cuando abran un PR / issue…", o cuando una rutina revise algo cada pocos minutos que podría llegar como evento.
version: 1.0.0
metadata:
  hermes:
    tags: [mack, triggers, webhooks, proactive]
    related_skills: [mack-dsa, mack-checkin]
---

# Triggers por evento

Un trigger le da a un bot una URL. Cuando un servicio hace POST ahí, Mack:
1. Verifica el secreto.
2. Descarta las entregas repetidas.
3. Junta los eventos que llegan en unos 15 segundos.
4. Despierta al bot con las instrucciones del trigger.

El bot contesta en su chat o responde `[SILENT]` si no hay nada que contar. Cada corrida cuenta contra el presupuesto del bot.

Las tools `trigger_*` son diferidas: carga su schema con `tool_describe` y llámalas con `tool_call`.

## Evento o rutina

| Lo que pide Iván | Usa |
|---|---|
| A una hora fija ("cada lunes", "a las 8") | Rutina (`cronjob` o el panel) |
| Cuando algo pase en un servicio que manda webhooks (GitHub, Stripe, Zapier, Make, IFTTT, Typeform…) | Trigger |
| Vigilar una página sin webhooks | Rutina con un prompt que termine en `[SILENT]` si no cambió |

## Procedimiento
1. Elige el bot: el dueño del dominio (`matrix_route` si dudas). Si es código, el bot `dev`, o tú mismo si no hay.
2. Escribe `instructions` como si le hablaras al bot:
   - qué revisar del evento
   - cuándo amerita avisarle a Iván y cuándo callar
   - qué entregar
   Ejemplo: "Para cada PR abierto o listo para revisión en ivansmb11/*, resume en 3 líneas qué cambia y marca riesgos. Callar si es un PR de dependabot."
3. Llama `trigger_create`:
   - Para GitHub usa `kind: github` y `githubEvents` solo con lo necesario (`pull_request`, `issues`, `issue_comment`, `push`, `workflow_run`…).
   - Para todo lo demás usa `kind: webhook`.
4. Prueba con `trigger_test` y un payload realista (para GitHub, uno con la forma de `pull_request` con `action: opened`). Revisa en el chat del bot que respondió bien, o que calló cuando debía.
5. Dale a Iván los pasos para el servicio:
   - **GitHub** (Settings → Webhooks → Add webhook del repo u organización): Payload URL = `url`, Content type = `application/json`, Secret = `secret`, y los eventos elegidos.
   - **Webhook genérico:** POST a `url` con header `Authorization: Bearer <secret>` y cuerpo JSON. Si el servicio manda `Idempotency-Key`, se usa para descartar las entregas repetidas.
   - El `secret` va solo en ese paso: no lo repitas en otros mensajes ni lo guardes en memoria.
6. Si `url` no empieza con una dirección pública, avísale a Iván: hoy Mack solo es accesible dentro de su tailnet, y GitHub no llegará hasta que `/hooks` se publique, por ejemplo con Tailscale Funnel.

## Mantenimiento
- "Ya no me avises de X": `trigger_update` con `enabled: false`. Bórralo solo si Iván lo pide.
- "Avísame menos / más": ajusta `instructions` con `trigger_update`; no crees otro trigger.
- Un trigger que despierta seguido y siempre calla gasta presupuesto sin valor: propón acotar `githubEvents` o pausarlo.
