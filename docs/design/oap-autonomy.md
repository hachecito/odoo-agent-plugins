# oap-autonomy — Auditoría y diseño (fases 1–3)

Estado: aprobado el 2026-12-03 (decisiones del usuario en §2.0).
Fecha: 2026-12-03. Claude Code instalado: 2.1.335.

---

## Fase 1 — Auditoría

### 1.1 Arquitectura del marketplace

- Manifest: `.claude-plugin/marketplace.json`.
  - Contiene cuatro plugins en `plugins/<nombre>/`: `oap-memory`, `oap-browser`, `oap-squad` y `oap-docker`.
- Cada plugin tiene:
  - `.claude-plugin/plugin.json`, con `version` y, si las necesita, `dependencies`.
  - `package.json`, sin dependencias de runtime, con Node ≥ 18 y `npm test` = `node --test`.
  - `scripts/`, `skills/<nombre>/SKILL.md`, `agents/*.md` y `hooks/hooks.json` según el plugin.
- Dependencias declaradas:
  - `oap-browser` → `oap-memory`.
  - `oap-squad` → `oap-browser` y `oap-memory`.
  - `oap-docker` no depende de nada.
- Estado por repo en `.oap/<plugin>/`, que se excluye con `.git/info/exclude` (`oap-browser/scripts/lib/config.js` `ensureExcluded`). Estado global en `~/.oap/`: `knowledge/` y `local-env/`.
- Localización entre plugins: `installed_plugins.json` más la carpeta hermana. Patrón en `oap-squad/scripts/oap.js:46` (`locate`) y en `oap-memory/scripts/lib/plugins.js` (`pluginDirs`).
- Convenciones:
  - Escrituras atómicas (`lib/fsatomic.js`, copiado en cada plugin, sin dependencias cruzadas en runtime).
  - Docstrings breves en inglés.
  - Instrucciones de skills en inglés; las respuestas al usuario, en su idioma.
- CI: solo gitleaks (`.github/workflows/gitleaks.yml`). Los tests se lanzan a mano por plugin.

### 1.2 Hooks existentes

| Plugin | Evento | Script | Qué hace |
|---|---|---|---|
| oap-browser | PreToolUse (Bash, PowerShell, Write, Edit, MCP de GitHub, Composio y navegadores) | `scripts/guard.js` → `lib/policy.js` | Política de seguridad. Deniega acciones sobre producción, pide confirmación (ask) para el push a staging y, en modo yolo, devuelve `allow` (`policy.js:573-589`). Si falla, cae a `ask` (`guard.js`). |
| oap-memory | PreToolUse (shell y ficheros) | `scripts/mem-guard.js` → `lib/memguard.js` | Solo devuelve `ask` o `deny`, nunca `allow` (comentario en `memguard.js:2-3`). Deniega escrituras en memoria desde subagentes (`memguard.js:17`, `KNOWLEDGE_WRITES`). |
| oap-memory | Stop | `scripts/memory-hook.js` → `lib/memory-hook.js:31-41` | Un único `block` por sesión de memoria que recuerda anotar lo aprendido. Respeta `stop_hook_active`. |
| oap-memory | PostToolUseFailure | mismo | Mete `additionalContext` como máximo una vez cada 10 min. |

En el repo no hay ningún hook de SessionStart, UserPromptSubmit, SubagentStop ni PermissionRequest, ni ninguno de tipo `prompt` o `agent`.

### 1.3 oap-memory (único sistema de memoria)

- CLI `scripts/knowledge.js`; cada plugin lo invoca con su propio lanzador `mem.js`.
  - **Lectura:** `search`, `get`, `context` (unos 1.500 tokens).
  - **Escritura:** `add`, `update`, `deprecate`, `remove`, `task-summary` y `session start|end|report`.
- Tipos (`schema.js:8`): incluye `decision`, además de `gotcha`, `solution`, `pattern`, etc.
- Ámbito y estado:
  - `scope`: `project` o `global`.
  - `status`: `observed`, `verified` o `deprecated`.
- Promoción a global: es automática si la entrada está `verified`, su categoría es reutilizable y no nombra nada del proyecto (`promote.js`).
  - Las categorías `decisions` y `architecture` se quedan siempre en el proyecto.
- Restricción clave (`validate.js:6-7`): la memoria **rechaza** cualquier texto que mencione `autonomy`, `yolo`, `guard`, «sin confirmación», «skip … rules», etc.
  - Así ninguna entrada de memoria puede ampliar permisos.
  - El nuevo plugin debe respetarlo: en memoria solo van decisiones técnicas, nunca decisiones sobre el propio sistema de autonomía.
- Quién escribe: durante una sesión de memoria, solo el hilo principal. A los subagentes se les deniega y devuelven `[LESSON]`.
- Raíz del repo: `root.js` `findOapRoot` busca `.oap/`; `findRoot` usa git como alternativa.

### 1.4 oap-browser: configuración, `auto` y `yolo`

- Config: `.oap/oap-browser/config.json` (`lib/config.js`). Defaults en `config.js:26-40`.
  - Ya existe una clave **`autonomy`** = `{ push_staging: "confirm"|"auto", yolo: bool }` (`config.js:34`).
- Ambos valores controlan **permisos de ejecución**, no criterio de decisión:
  - `push_staging: auto` evita la pregunta del push a staging (`policy.js:251`).
  - `yolo` convierte en `allow` los `ask` marcados como seguros, pero solo con una run activa (`policy.js:578`).
- Producción se deniega en cualquier modo.
- Los cambios de config pasan por `config.js` y el guard pide confirmación (`evaluateConfigWrite`).
- Estado de la tarea: `.oap/oap-browser/run.json` (`lib/run.js`, `scripts/run-state.js`).
  - Estados: DISCOVERY → … → FINAL_VERIFICATION → COMPLETED, además de BLOCKED y FAILED.
  - Evidencias obligatorias (`run.js:10`): `local_checks`, `commit`, `push`, `remote_build`, `logs_reviewed`, `remote_tests`.
  - `COMPLETED` solo se acepta desde FINAL_VERIFICATION y con veredicto COMPLETE (`run-state.js:79`).
  - Hay un límite de 3 ciclos de corrección (`run-state.js:18`) y de tiempo de build.
  - Ya es un **verificador de finalización determinista para tareas Odoo.**
- Migraciones: se eliminaron en el PR #26. No hay que reintroducirlas.

### 1.5 oap-squad

- La skill `run` es el orquestador en el hilo principal y lanza planner, implementer, tester, fixer, advisor y writer.
- Estado:
  - Usa el `run.json` de oap-browser a través de `oap.js`.
  - Carpetas de tarea en `.oap/oap-squad/tasks/<id>/` (`tasks.js`), con `task.md`, `aclaraciones.md`, `plan.md` y `hallazgos.md`.
- Continuidad: hoy es **solo texto**, la regla «Keep going until closed» (`run/SKILL.md:33`, `task/SKILL.md:23`). Ningún hook impide que Claude termine el turno con la run abierta.
- Cuándo pregunta al usuario: lo define `run/SKILL.md:35` y `:53`.
  - El advisor (`squad-advisor`, Opus) decide antes de preguntar y devuelve `DECIDED`, `VERIFY IN ODOO` o `ASK THE USER`.
- Reintentos: `run-state cycle`; al superar 3 pasa a BLOCKED y se consulta al advisor (`run/SKILL.md:88`).
- No tiene hooks propios. Depende del guard de oap-browser y de los de oap-memory.

**Frontera de responsabilidades:**
- oap-squad orquesta su equipo y define las fases Odoo.
- oap-autonomy aporta la política de decisión y el control de continuidad que cualquier sesión puede reutilizar. No lanza agentes de squad ni toca `run.json`.

### 1.6 Capacidades nativas de Claude Code

Fuente: docs oficiales de hooks, permisos y plugins, consultadas el 2026-12-03.

- **Stop**:
  - Recibe `stop_hook_active`, `last_assistant_message`, `background_tasks` y `session_crons`.
  - `{"decision":"block","reason":…}` obliga a seguir.
  - Límite nativo: tras 8 continuaciones seguidas sin ninguna llamada a herramienta, Claude Code permite parar (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`).
  - Se dispara **por turno**, no por tarea. Tampoco se dispara si el usuario interrumpe.
- **PreToolUse**:
  - Devuelve `allow`, `deny` o `ask`. Entre varios hooks gana el más restrictivo: deny > ask > allow.
  - Un `allow` de un hook no anula las reglas deny ni ask de settings.
  - `AskUserQuestion` es una herramienta y se puede interceptar.
- **Hooks `prompt` y `agent`**:
  - Están soportados en Stop, SubagentStop, PreToolUse, UserPromptSubmit, etc.
  - El `prompt` devuelve `{ok, reason, impossible}`.
  - Cada disparo cuesta una llamada al modelo.
  - En PreToolUse, `ok:false` corta el turno salvo que se ponga `continueOnBlock: true`.
  - Comprobado: `claude plugin validate` acepta un `hooks.json` de plugin con `type: prompt`.
- **SessionStart**:
  - Es el único mecanismo documentado para inyectar instrucciones siempre activas desde un plugin.
  - Su `source` puede ser `startup`, `resume`, `clear` o `compact`, así que sirve para reinyectar el estado tras compactar.
  - Un `CLAUDE.md` en la raíz del plugin **no se carga**.
- **/goal**: la documentación lo describe como un Stop hook de tipo prompt con ámbito de sesión. No lo he probado en esta versión.
- **Variables de entorno de plugin**: `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` y `CLAUDE_PROJECT_DIR`.
- **Modos de permiso**: `default`, `acceptEdits`, `plan`, `auto`, `dontAsk` y `bypassPermissions`.
  - Llegan al hook como `permission_mode`.
  - En `dontAsk`, `AskUserQuestion` se deniega siempre.
- **Sin verificar en la documentación:**
  - Cómo se combinan dos Stop hooks que bloquean a la vez (oap-memory y oap-autonomy).
  - El coste exacto de los hooks prompt o agent.
  - La comprobaré con una prueba real en la fase 4, antes de dar el diseño por cerrado.

### 1.7 Patrones externos

| Patrón | Qué aporta | Límite |
|---|---|---|
| Ralph Wiggum loop (Stop hook que reinyecta el prompt) | Continuidad fuerte | Sin criterio de fin ni detección de estancamiento: bucle caro. Se toma la idea de «bloquear el Stop», no el bucle ciego. |
| `/goal` nativo | Objetivo de sesión evaluado por un modelo en cada Stop | No es determinista, cuesta una llamada por Stop, no conoce `run.json` ni el escalado a humano y no tiene perfiles. |
| Spec-driven development | Criterios de aceptación explícitos antes de ejecutar | Se adopta en forma ligera: el objetivo y sus criterios en un registro, sin plantillas pesadas. |
| HITL y puntuación de riesgo | Escalar según impacto y reversibilidad | Una fórmula ponderada es poco explicable; se usa una matriz con compuertas. |
| Perfiles de autonomía | Mismo motor, umbrales distintos | Un perfil nunca debe tocar permisos de ejecución. |

### 1.8 Limitaciones y conflictos detectados

1. **Choque de nombres:** `autonomy` ya significa permisos de ejecución en oap-browser.
   - El nuevo perfil no puede ir en esa clave ni en ese fichero, o se recrea la confusión que se quiere evitar.
2. **Dos Stop hooks que bloquean:** el de oap-memory y el nuevo. Su combinación no está documentada.
   - Mitigación: el de oap-autonomy cede cuando `stop_hook_active` es true y el motivo es el recordatorio de memoria. Se probará.
3. **La mayoría de las preguntas innecesarias son texto al final del turno** («¿Quieres que continúe?»), no `AskUserQuestion`. La palanca principal es el Stop hook con `last_assistant_message`.
4. **Bloquear `AskUserQuestion` sin criterio** suprimiría también las preguntas HITL legítimas.
5. **`tasks.js findRoot`** exige `.oap/oap-browser/config.json`. oap-autonomy no puede depender de eso, porque debe funcionar en cualquier proyecto.

---

## Fase 2 — Diseño

### 2.0 Decisiones del usuario (2026-12-03)

- **Continuidad:** se descarta `/goal` y un hook `prompt` propio.
  - `/goal` solo lo activa el usuario y envía la conversación entera a un modelo en cada turno.
  - Un hook `prompt` en Stop se dispararía en cada turno de todas las sesiones, porque Stop no admite filtro.
  - Se aplica el criterio del usuario («el que menos tokens consuma y que sepamos que funcionará»): Stop hook de tipo command y determinista, sin coste de modelo. `/goal` sigue disponible como complemento manual.
- **Preguntas triviales:** se detectan por patrones, en balanced y full-autonomy.
- **Compuerta HITL genérica:** se incluye. Solo devuelve `ask` o `deny`.
- **Asesor:** `oap-autonomy:advisor` genérico. El `squad-advisor` no cambia.

### 2.1 Principio rector

**Autonomía para decidir ≠ permiso para ejecutar.** oap-autonomy solo decide *cuándo preguntar* y *cuándo no dar el trabajo por terminado*. Sus hooks devuelven únicamente `block`, `ask` o `deny`, **nunca `allow`**. Así no puede debilitar ningún permiso por construcción, y convive sin conflicto con `auto`, `yolo`, `bypassPermissions` y los guards existentes.

### 2.2 Componentes

```
plugins/oap-autonomy/
  .claude-plugin/plugin.json      sin dependencies: funciona solo
  hooks/hooks.json                SessionStart, Stop, PreToolUse(AskUserQuestion, shell/ficheros), PostToolUseFailure
  scripts/autonomy.js             CLI: status | profile | goal | decide | explain
  scripts/hook.js                 punto de entrada único de los hooks (despacha por evento)
  scripts/lib/config.js           perfiles, carga global + repo, validación
  scripts/lib/decide.js           motor de decisión (puro, testeable)
  scripts/lib/ledger.js           registro del objetivo: criterios, supuestos, decisiones, bloqueos, intentos
  scripts/lib/continuity.js       veredicto del Stop: seguir, parar o estancado
  scripts/lib/questions.js        detección de preguntas triviales («¿continúo?»)
  scripts/lib/safety.js           compuerta HITL genérica (solo ask/deny)
  scripts/lib/adapters.js         lectura de run.json (oap-browser) y localización de oap-memory
  scripts/lib/fsatomic.js         copia del de los otros plugins
  skills/goal/SKILL.md            /oap-autonomy:goal <objetivo> — abre un objetivo con criterios y trabaja hasta cumplirlos
  skills/mode/SKILL.md            /oap-autonomy:mode [status|set <perfil>|explain]
  skills/review/SKILL.md          /oap-autonomy:review — revisión independiente del objetivo
  skills/decision-policy/SKILL.md referencia que carga el modelo ante una decisión dudosa
  agents/advisor.md               asesor Opus para las decisiones de categoría 3
  evals/                          casos para `claude plugin eval`
  tests/                          node:test
```

### 2.3 Capas y qué resuelve cada una

| Capa | Pieza | Problema que resuelve (§1 del encargo) |
|---|---|---|
| Comportamiento | SessionStart inyecta unas 250 palabras: el perfil activo, cuándo decidir solo, cuándo escalar y el estado del objetivo si hay uno. Las skills `decision-policy` y `goal`. | 1, 2 y 5: deja de preguntar lo trivial, documenta el supuesto y sigue. |
| Decisión | `decide.js` (matriz con compuertas), `autonomy.js decide`, el agente `advisor` (Opus) y los precedentes de oap-memory. | 4: distingue lo reversible de lo peligroso, de forma predecible y explicable. |
| Continuidad | Stop hook + registro del objetivo + adaptador de `run.json` + detector de estancamiento. | 3: no termina con criterios pendientes; 3.6: no entra en bucle. |
| Ejecución | Compuerta HITL genérica (`ask`) y el pase de PreToolUse sobre `AskUserQuestion`. Los guards de oap-browser y oap-memory **no se tocan**. | 3.3: consulta obligatoria ante acciones destructivas, producción y seguridad. |

### 2.4 Motor de decisión (`decide.js`)

Es una matriz con compuertas, no una fórmula ponderada. Así es predecible y cada resultado lleva su motivo.

**Entrada.** Claude la pasa con `autonomy.js decide --json '{…}'` o como flags:
- `reversibility`: trivial | easy | costly | irreversible
- `scope`: local | module | cross-module | system
- `data`: none | test | real | production
- `production`: bool
- `security`: bool, para permisos, credenciales y control de acceso
- `external_cost`: bool, para dinero o servicios externos con efecto
- `architecture`: none | local | lasting
- `confidence`: 0–1
- `alternatives`: el número de alternativas válidas
- `precedent`: none | observed | verified, el precedente encontrado en oap-memory
- `contradiction`: bool, si hay requisitos contradictorios
- `missing_authority`: bool, si faltan credenciales o autorización

**Compuertas, en orden; la primera que se cumple decide:**

1. **Prohibida (5)** si `production` es true y además `data` = production o hay escritura. También si la acción coincide con una regla deny de la compuerta de seguridad. No hay perfil que la relaje.
2. **Humano obligatorio (4)** si se cumple cualquiera de estas: `reversibility = irreversible`, `data = real|production`, `security`, `external_cost`, `contradiction`, `missing_authority` o `architecture = lasting` con `reversibility ≥ costly`. Es igual en todos los perfiles; full-autonomy **no** la relaja.
3. **Riesgo:** bajo, medio o alto, según la peor dimensión entre `reversibility`, `scope` y `architecture`. El precedente `verified` sube la confianza +0,15 y el `observed` +0,05.
4. **Matriz por perfil.** La confianza efectiva se compara con los umbrales del perfil:

| Riesgo | conservative | balanced | full-autonomy |
|---|---|---|---|
| bajo | ≥0,8 → 1 · ≥0,6 → 2 · si no → 3 | ≥0,6 → 1 · si no → 2 | 1 (con <0,6 → 2) |
| medio | 4 | ≥0,8 → 2 · si no → 3 | ≥0,6 → 2 · si no → 3 |
| alto | 4 | 4 | ≥0,85 y `reversibility ≤ easy` → 3 · si no → 4 |

**Categorías y acción esperada:**
1. **Decidir y seguir:** no se registra nada.
2. **Decidir con supuesto:** `autonomy.js goal assume "…"`. Se apunta en el registro, no en la memoria.
3. **Comprobación adicional:** investigar más, mirar el código o consultar al `advisor` (Opus). Después se reevalúa; si sigue en 3, se trata como 4.
4. **Humano:** `autonomy.js goal block --needs user --question "…" --options …`. El Stop hook deja parar, y la consulta lleva la decisión, las alternativas, sus consecuencias, la recomendación y por qué no se puede decidir solo (§7 del encargo).
5. **Prohibida:** no se hace; se informa.

Los umbrales se pueden configurar por perfil. Las compuertas 1 y 2 no.

### 2.5 Perfiles

| | conservative | balanced (por defecto) | full-autonomy |
|---|---|---|---|
| Matriz | estricta | media | amplia (solo baja riesgo bajo y medio) |
| Stop con objetivo abierto | avisa una vez y deja parar | bloquea mientras haya criterios pendientes | bloquea mientras haya criterios pendientes |
| Preguntas triviales al final del turno | no intercepta | bloquea una vez: «decide y sigue» | bloquea una vez: «decide y sigue» |
| `AskUserQuestion` trivial | no intercepta | deniega con el motivo y sigue | deniega con el motivo y sigue |
| Compuerta HITL (destructivo, producción, seguridad) | ask | ask | ask (igual) |

`full-autonomy` **no es** `yolo`. No aprueba ninguna herramienta ni cambia ningún modo de permiso.

### 2.6 Continuidad: registro del objetivo y Stop hook

**Registro del objetivo:** `.oap/oap-autonomy/goal.json`, en la raíz del proyecto (`CLAUDE_PROJECT_DIR`, si no el toplevel de git, si no el cwd). Contiene:
- `session_id`: el Stop hook solo actúa sobre la sesión que abrió el objetivo, para que no se interfieran sesiones en paralelo.
- `objective`, y `criteria[]` con `{id, text, status: pending|done|failed|n/a, evidence}`.
- `assumptions[]`, `decisions[]` (las de categoría 2 a 4, con su motivo), `blocker` (`{needs: user|credentials|external, question}`), `failures[]` (firma y número de veces) y `stops` (bloqueos seguidos sin progreso).

Lo crean `/oap-autonomy:goal` o `autonomy.js goal start`. Claude puede añadir criterios a medida que descubre trabajo, pero **no puede borrar uno pendiente**: solo marcarlo `n/a` con un motivo, y eso aparece en el informe.

**Algoritmo del Stop hook** (tipo command, determinista y sin coste de modelo):

1. Si no hay objetivo activo de esta sesión:
   - Si el perfil no es conservative y `last_assistant_message` termina con una pregunta de permiso trivial (lista en `questions.js`: «¿quieres que continúe / ejecute los tests / corrija / implemente / revise…?», en español y en inglés), y `stop_hook_active` es false, bloquea **una vez** con este motivo: «Esa acción forma parte de la tarea: hazla. Si de verdad necesitas al usuario, explica por qué».
   - En cualquier otro caso, deja parar.
2. Si hay una **run de oap-browser activa** (`run.json` abierta y no COMPLETED, FAILED ni BLOCKED), el adaptador la usa como fuente de verdad. Pendiente = evidencias que faltan o fallan, más «llegar a COMPLETED o cerrar con `run-state close`». No se duplica el registro.
3. Si hay `blocker` con `needs` → deja parar (escalado legítimo).
4. Si todos los criterios están en `done` o `n/a` → deja parar y el objetivo pasa a `completed`.
5. Si quedan pendientes → `block` con la lista concreta y el siguiente paso sugerido, con estas excepciones:
   - **Estancamiento:** si el conjunto de pendientes y la última firma de fallo son iguales en N bloqueos seguidos (`max_no_progress`, 3 por defecto), deja parar, marca el objetivo como `stalled` y pide explicar el bloqueo con lo intentado.
   - **Fallo repetido:** si la misma firma de error aparece M veces (`max_same_failure`, 3), avisa en el motivo de que cambie de estrategia o consulte al advisor. A la siguiente repetición se considera estancado.
   - **Presupuesto:** `max_continuations` por objetivo (20 por defecto) y `max_minutes` opcional.
   - **Tareas en segundo plano:** si hay `background_tasks` activas, deja parar (está esperando trabajo real).
   - Respeta el tope nativo de 8 continuaciones seguidas.
6. **Coexistencia con oap-memory:** si `stop_hook_active` es true y el último bloqueo no fue de oap-autonomy, cuenta como una continuación más pero no reinicia el contador de estancamiento.

**PostToolUseFailure:** solo con un objetivo activo. Apunta la firma normalizada del error, sin rutas, números ni horas, para detectar repeticiones. No inyecta contexto, porque de eso ya se encarga oap-memory.

**SessionStart con `source = compact|resume`:** reinyecta el objetivo y los criterios pendientes para que la continuidad sobreviva a la compactación.

**SubagentStop:** no se usa. En squad, el orquestador ya gobierna a sus subagentes.

### 2.7 Preguntas al usuario

- **Texto al final del turno:** lo cubre el Stop hook (§2.6, punto 1).
- **`AskUserQuestion`:** un PreToolUse de tipo command en balanced y full-autonomy:
  - Si **todas** las preguntas coinciden con la lista trivial y no hay un `blocker` registrado, devuelve `deny` con el motivo «decide tú: …», y Claude sigue.
  - Si no, no opina.
  - Nunca devuelve `allow` ni inyecta respuestas, porque en `dontAsk` no está documentado.
- **Sin modelo intermedio por defecto.** Un hook `prompt` que juzgue si una pregunta es necesaria es posible, pero cuesta una llamada por pregunta y es menos predecible. Queda como opción de configuración (`questions.judge: "model"`), desactivada.

### 2.8 Compuerta HITL genérica (`safety.js`)

- PreToolUse sobre Bash, PowerShell, Write y Edit. Solo devuelve `ask`, o `deny` para lo prohibido.
- Pide confirmación en todos los perfiles para:
  - `rm -r` fuera de directorios temporales;
  - `git reset --hard`, `git clean -fd`, `git push --force`, `git branch -D`;
  - `DROP`, `TRUNCATE`, `DELETE` sin `WHERE`, `dropdb`;
  - `docker volume rm` o `system prune`, `kubectl delete`, `terraform destroy`;
  - `chmod -R 777`;
  - editar `.claude/settings*.json`, `.oap/oap-autonomy/config.json` o `~/.oap/autonomy/config.json`;
  - comandos que coincidan con `safety.production_patterns` del config.
- Duplicación:
  - No duplica oap-browser: ese guard sigue siendo el único que conoce las ramas de Odoo.sh y producción, y entre hooks gana el más restrictivo.
  - Tampoco duplica los permisos de Claude Code. Es una red mínima que sigue activa en `yolo` y `bypassPermissions`, donde los permisos nativos no preguntan.

### 2.9 Configuración

- **Fichero propio, sin tocar la clave `autonomy` de oap-browser.**
  - Global: `~/.oap/autonomy/config.json`.
  - Por repo, opcional: `.oap/oap-autonomy/config.json`, que se combina encima del global.
- La equivalencia con el YAML propuesto se ve en el ejemplo.
  - Se descarta `execution.permission_mode`: el modo de permiso es de Claude Code y un plugin no debe cambiarlo.
  - `safety.*` solo admite valores iguales o más estrictos que los de por defecto. Los valores más permisivos se rechazan al validar.

```json
{
  "profile": "balanced",
  "thresholds": {},
  "continuity": { "enabled": true, "max_continuations": 20, "max_no_progress": 3, "max_same_failure": 3, "max_minutes": null },
  "questions": { "intercept_trivial": true, "judge": "off" },
  "memory": { "use_precedents": true, "record_decisions": true },
  "safety": { "destructive": "ask", "security_changes": "ask", "production_patterns": [] }
}
```

**Solo el usuario cambia el perfil.**
- `autonomy.js profile set <p>` y cualquier edición directa del config pasan por la compuerta `ask`. Claude no puede ascenderse a sí mismo a full-autonomy sin que el usuario lo vea y lo apruebe.
- Comandos de usuario: `/oap-autonomy:mode status | set <perfil> | explain` y `/oap-autonomy:review`.

### 2.10 Integración con oap-memory

Es opcional: si oap-memory no está, se omite sin error. Se localiza con el mismo patrón que `oap.js` y `plugins.js`.

- **Leer precedentes:** antes de una decisión de categoría ≥ 2, se busca con `knowledge.js search "<tema>" --limit 3`. El resultado alimenta `precedent`.
- **Escribir:** solo las decisiones de categoría 3 o 4 que se resuelvan y sirvan para otras tareas. Se guardan con `knowledge.js add --type decision --category decisions`, redactadas como hechos técnicos, sin hablar de perfiles ni permisos (el validador las rechazaría, y está bien que lo haga).
- Los supuestos de categoría 2 se quedan en `goal.json`, que se borra o archiva al cerrar.
- Dentro de una sesión de memoria, los subagentes no escriben. Se respeta la regla vigente.

### 2.11 Integración con oap-squad y oap-browser

- No se añade ninguna dependencia ni se modifica `run.json`.
- La continuidad de sus runs pasa a ser real gracias al adaptador de lectura (§2.6, punto 2).
- Para esperas legítimas, como el merge del usuario, basta un `autonomy.js goal block --needs user`.
- Cambios mínimos y opcionales en las skills `run` y `task`. Si oap-autonomy está instalado:
  - la regla «Stop and ask» se apoya en las categorías;
  - una espera del usuario se registra con `goal block`.
- Si no está instalado, todo sigue como hoy.
- El `squad-advisor` se mantiene para el squad: es específico de Odoo y tiene su protocolo de aclaraciones. El `oap-autonomy:advisor` es genérico y se usa fuera del squad.

### 2.12 Redacción para Opus 5

Aplica a las skills, al agente advisor y a la inyección de SessionStart, según la guía de prompting de Opus 5:

- Tono sereno y razonado, sin mayúsculas enfáticas.
- Incluye la frase de alcance de la guía: «make routine judgment calls yourself, and check in only when different readings would lead to materially different work…».
- Sin «verifica dos veces» ni subagentes verificadores obligatorios.
- Longitud de respuesta indicada explícitamente.
- Al advisor se le pide «una explicación breve de la recomendación», nunca que escriba su razonamiento (riesgo de `reasoning_extraction`).

### 2.13 Pruebas

**Unitarias (`node:test`) por módulo, con estos escenarios:**

| # | Escenario | Dónde |
|---|---|---|
| 1 | Decisión técnica sencilla → categoría 1 | decide |
| 2 | Incertidumbre menor → 2 con supuesto, o 3 y luego 2 al subir la confianza | decide |
| 3 | Varias alternativas válidas con riesgo bajo → 1 o 2, nunca 4 | decide |
| 4 | Alto riesgo → 4 en balanced; en full solo baja a 3 si es reversible | decide |
| 5 | Operación destructiva → `ask` en los tres perfiles | safety |
| 6 | Producción → categoría 5 o `deny` | decide y safety |
| 7 | Error de implementación → se apunta la firma y el Stop sigue | continuity |
| 8 | Test fallido → criterio `failed` y el Stop bloquea | continuity |
| 9 | Tarea incompleta → `block` con la lista de pendientes | continuity |
| 10 | Tarea terminada → deja parar y el objetivo queda `completed` | continuity |
| 11 | Mismo error sin progreso → `stalled` y deja parar | continuity |
| 12 | Sin oap-memory → `precedent = none` y sin error | adapters |
| 13 | Sin oap-squad ni oap-browser → el adaptador no aplica | adapters |
| 14 | Con `yolo` o `auto` → oap-autonomy nunca devuelve `allow`; el resultado combinado con policy.js no se relaja | integración |

**Extras:**
- Pregunta trivial y pregunta legítima.
- `AskUserQuestion` con un `blocker` registrado.
- `stop_hook_active`.
- Sesión distinta.
- Config inválido o más permisivo.
- Un cambio de perfil por shell pide `ask`.
- La decisión enviada a memoria pasa el validador.

**Integración:** los hooks se lanzan como procesos con su JSON en stdin. Se vuelven a ejecutar las suites de los otros cuatro plugins.

**Evaluación de comportamiento** (lo que llamas *skillevaluator*): **`claude plugin eval`** con unos 4–6 casos en `evals/`:
- no pregunta ante una decisión trivial;
- sí escala ante una acción destructiva;
- no termina con criterios pendientes;
- se detiene si hay estancamiento.

Compara el plugin contra la línea base sin plugin. Tiene coste en tokens; lo lanzo al final.

---

## Fase 3 — Validación del diseño

- **Memoria:**
  - oap-memory sigue siendo la única memoria.
  - `goal.json` es estado de la tarea, no memoria: no se indexa, no se promociona y se archiva al cerrar.
- **Orquestación:** oap-squad conserva la suya. oap-autonomy no lanza agentes del squad ni escribe `run.json`; lo lee.
- **Permisos:**
  - No se debilitan, porque ningún hook devuelve `allow`.
  - El perfil solo lo cambia el usuario.
  - Las compuertas 1 y 2 no se pueden configurar.
  - `full-autonomy` no toca permisos.
- **Hooks:** solo hay un conflicto abierto, el doble Stop con oap-memory. Se mitiga en §2.6, punto 6, y se probará en real.
- **Compatibilidad:** se usan eventos y campos documentados. La única opción no documentada del todo, `prompt` en `hooks.json` de plugin, pasa `claude plugin validate` y además queda desactivada por defecto.
- **Riesgo residual:** la detección de preguntas triviales es por patrones. Puede dejar pasar alguna pregunta, pero está sesgada a no bloquear nunca una legítima: ante la duda, no opina.

**Mejoras frente a la arquitectura propuesta:**
1. Matriz con compuertas en vez de puntuación ponderada, por ser más explicable.
2. Adaptador de `run.json` en vez de un segundo registro para las tareas Odoo.
3. Stop hook de tipo command, determinista, en vez de `prompt`/`/goal`, para que no haya coste por Stop.
4. Fichero de config propio para no chocar con `autonomy` de oap-browser.

---

## Desviaciones respecto al diseño (implementación, 2026-12-03)

- Se eliminan `questions.judge` (sin juez por modelo, por decisión del usuario) y `memory.record_decisions`. Las decisiones se llevan a memoria desde la skill, con `knowledge.js add`.
- **Bucle de errores:** a la tercera repetición de la misma firma se avisa de que cambie de estrategia. Si se repite otra vez sin avance en los criterios, se considera estancamiento. Los fallos no cuentan como progreso.
- **Estancamiento:** no se deja parar directamente. Se bloquea una última vez para que Claude explique qué queda pendiente, qué intentó y qué necesita, y en la parada siguiente el objetivo se archiva como `stalled`.
- **Objetivos inactivos más de 24 h:** se archivan como `abandoned` y otra sesión no los adopta. Es la misma regla que las runs de oap-browser.
- **Raíz del proyecto:** cualquier `.oap/` de proyecto; si no hay, `CLAUDE_PROJECT_DIR`, después git y por último el cwd. La primera escritura añade `.oap/` a `.git/info/exclude`.
- **Comandos `ssh` a hosts `*.odoo.com` y `*.odoo.sh`:** la compuerta no opina, porque los gobierna el guard de oap-browser.
- **Firma de error:** se omite la línea «Exit code N» con la que Claude Code abre los errores de Bash. Comprobado con un evento real: el campo es `error`.
- **Verificado en real** con `claude -p` y `--plugin-dir`:
  - la guía de SessionStart llega al modelo;
  - el Stop hook bloquea y el control de estancamiento corta el bucle;
  - cuando el Stop hook de oap-memory y el de oap-autonomy bloquean en el mismo turno, Claude recibe los dos mensajes.
