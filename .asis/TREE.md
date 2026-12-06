# Asis · Árbol de Contexto

> Repositorio: `yk11-1/asis` · Rama base: `main` · Fuente: `.asis/tree.json`

## Mapa de evolución (abajo → arriba)

```mermaid
flowchart BT
  root["Asis · main"]
  phase_sesion_1["Sesión 1 · Shell Papel Puro (✓ main @ d8b2e41)"]
  root --> phase_sesion_1
  phase_sesion_2["Sesión 2 · Árbol v2 & Crónica (✓ main @ 161dab6)"]
  phase_sesion_1 --> phase_sesion_2
  phase_fase_2_piso_1["Fase 2 · Motor .md + Colores R1–R4 (✓ main @ 119c86e)"]
  phase_sesion_2 --> phase_fase_2_piso_1
  phase_fase_3_daemon["Fase 3 · Unified Planner Daemon (✓ main @ 1247895)"]
  phase_fase_2_piso_1 --> phase_fase_3_daemon
  phase_fase_4_planner_rounds["Fase 4 · Rondas & Chapter Scrubber (✓ main @ 3daca3c)"]
  phase_fase_3_daemon --> phase_fase_4_planner_rounds
  phase_fase_5_notes_embeds["Fase 5 · Notas de Repo & Embeds HTML/SVG (✓ main @ 3288a49)"]
  phase_fase_4_planner_rounds --> phase_fase_5_notes_embeds
  phase_fase_6_async_reading["Fase 6 · Lectura, Borradores & Aprobación Asíncrona (✓ main @ ad24f61)"]
  phase_fase_5_notes_embeds --> phase_fase_6_async_reading
  node_shell_papel_puro["Shell Papel Puro y Timeline · UI & Foco"]
  phase_sesion_1 --> node_shell_papel_puro
  node_motor_decision_topbar["Aprobar y Feedback en Barra Única · Motor de Plan"]
  phase_sesion_2 --> node_motor_decision_topbar
  node_arbol_bottom_up["Motor Abajo → Arriba y Foco · Árbol de Contexto"]
  phase_sesion_2 --> node_arbol_bottom_up
  node_metodo_cronica_github["Crónica GitHub y Study Drawer · Método Evidencia"]
  phase_sesion_2 --> node_metodo_cronica_github
  node_fase2_motor_md_puerto_estable["Motor .md Único y Puerto Determinista · Motor de Plan"]
  phase_fase_2_piso_1 --> node_fase2_motor_md_puerto_estable
  node_fase2_remarcador_colores_espera_viva["Remarcador Acumulado R1–R4 y Espera Viva · UI & Foco"]
  phase_fase_2_piso_1 --> node_fase2_remarcador_colores_espera_viva
  node_unified_planner_daemon["Unified Planner Daemon (/planner) · Motor de Plan"]
  phase_fase_3_daemon --> node_unified_planner_daemon
  node_chapter_scrubber_and_rounds["Chapter Scrubber, Timeline y Rondas · UI & Foco"]
  phase_fase_4_planner_rounds --> node_chapter_scrubber_and_rounds
  node_inline_html_svg_embeds["Widgets HTML/SVG Inline en Markdown · UI & Foco"]
  phase_fase_5_notes_embeds --> node_inline_html_svg_embeds
  node_async_approvals_409_guards["Aprobación Asíncrona y Guardas 409 · Motor de Plan"]
  phase_fase_6_async_reading --> node_async_approvals_409_guards
  node_live_repo_notes_sse["Notas Vivas por Repo + CLI + Merge 3-Way · Método Evidencia"]
  phase_fase_6_async_reading --> node_live_repo_notes_sse
  node_reading_tools_draft_persistence["Herramientas de Lectura y Borradores por Ronda · UI & Foco"]
  phase_fase_6_async_reading --> node_reading_tools_draft_persistence
```

## Crónica de fases

| # | Fase | Estado | Fecha | Rama / Commit | Resumen y motivo si no está en main |
| - | ---- | ------ | ----- | ------------- | ----------------------------------- |
| 1 | **Sesión 1 · Shell Papel Puro** | En main ✓ | 2026-11-24 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`d8b2e410f`](https://github.com/yk11-1/asis/commit/d8b2e410f) | Rail de 56 px, Review Card acoplada sobre Timeline de 204 px, Pinpoint activo por defecto y recarga v2 sin cerrar pestañas. |
| 2 | **Sesión 2 · Árbol v2 & Crónica** | En main ✓ | 2026-11-25 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`161dab659`](https://github.com/yk11-1/asis/commit/161dab659) | Árbol de Contexto abajo → arriba con cápsula histórica, barra única con Aprobar integrado, Study Drawer y espejo citable .asis/TREE.md. |
| 3 | **Fase 2 · Motor .md + Colores R1–R4** | En main ✓ | 2026-11-25 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`119c86e43`](https://github.com/yk11-1/asis/commit/119c86e43) | Motor Markdown unificado (.html → .md), puerto local determinista por archivo, espera viva sin cortina y remarcador acumulado R1–R4. |
| 4 | **Fase 3 · Unified Planner Daemon** | En main ✓ | 2026-11-29 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`12478955f`](https://github.com/yk11-1/asis/commit/12478955f) | Motor HTTP unificado (/planner) sobre daemon loopback persistente, identidad canónica entre worktrees, gates con lease invertido y stream SSE único por origen. |
| 5 | **Fase 4 · Rondas & Chapter Scrubber** | En main ✓ | 2026-12-01 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`3daca3c46`](https://github.com/yk11-1/asis/commit/3daca3c46) | Rondas R1–R4 enlazadas a feedback, presencia duradera de pestañas, agrupación por repositorio en sidebar y Chapter Scrubber compacto. |
| 6 | **Fase 5 · Notas de Repo & Embeds HTML/SVG** | En main ✓ | 2026-12-03 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`3288a496e`](https://github.com/yk11-1/asis/commit/3288a496e) | Notas conceptuales persistidas por repositorio y widgets HTML/SVG aislados en Markdown con tokens semánticos del tema y anotación in-place. |
| 7 | **Fase 6 · Lectura, Borradores & Aprobación Asíncrona** | En main ✓ | 2026-12-05 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`ad24f61f1`](https://github.com/yk11-1/asis/commit/ad24f61f1) | Herramientas Annotate/Cursor/Highlight, Study Marks locales, borradores persistentes por ronda, aprobación sin gate activo, CLI asis notes y merge 3-way. |

## Pilares del proyecto

- **Motor de Plan** (`motor`): Unified Planner loopback, compuerta gate asíncrona, guardas HTTP 409 y cliente CLI.
- **UI & Foco** (`ui`): Shell Papel Puro, Chapter Scrubber, herramientas de lectura, borradores por ronda y embeds HTML/SVG.
- **Árbol de Contexto** (`arbol`): Mapa vivo abajo → arriba por proyecto, consultable en modo foco o historial completo.
- **Método Evidencia** (`metodo`): Crónica versionada (.asis/tree.json + .asis/TREE.md), notas vivas por repositorio y pruebas en sandbox.

## Fichas por concepto (Planificación Basada en Evidencia)

### Shell Papel Puro y Timeline

**Pilar:** UI & Foco · **Fase:** Sesión 1 · Shell Papel Puro · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`d8b2e410f`](https://github.com/yk11-1/asis/commit/d8b2e410f)

1. **Qué es / qué NO es:** Interfaz Papel Puro monocromática de alto contraste con iconografía Iconoir, Review Card acoplada al Timeline y modo foco minimalista. *No es:* No modifica el parser Markdown ni rompe los modos de ancho completo o lectura.
2. **Respaldo (PRD / ADR / archivos):** packages/editor/App.tsx · packages/editor/components/AsisReviewCard.tsx · packages/editor/styles/asis-shell.css (Código: [`packages/editor/styles/asis-shell.css`](https://github.com/yk11-1/asis/blob/main/packages/editor/styles/asis-shell.css))
3. **Lagunas y estado Git:** Integrado en main @ d8b2e410f.
4. **Cómo sabes que funcionó:** DOM_TESTS=1 bun test packages/editor/components/AsisShell.test.tsx en verde.

### Aprobar y Feedback en Barra Única

**Pilar:** Motor de Plan · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`161dab659`](https://github.com/yk11-1/asis/commit/161dab659)

1. **Qué es / qué NO es:** Variante horizontal placement="topbar" de AsisReviewCard integrada en .graph-topbar, conectada a los endpoints de decisión y feedback. *No es:* No altera el comportamiento de placement="lane" ni "docked-left" en vista Plan.
2. **Respaldo (PRD / ADR / archivos):** packages/editor/components/AsisReviewCard.tsx · packages/editor/App.tsx (Código: [`packages/editor/components/AsisReviewCard.tsx`](https://github.com/yk11-1/asis/blob/main/packages/editor/components/AsisReviewCard.tsx))
3. **Lagunas y estado Git:** Integrado en main @ 161dab659.
4. **Cómo sabes que funcionó:** Test DOM de aprobación/feedback desde vista Árbol en verde.

### Motor Abajo → Arriba y Foco

**Pilar:** Árbol de Contexto · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`161dab659`](https://github.com/yk11-1/asis/commit/161dab659)

1. **Qué es / qué NO es:** Motor determinista computeBottomUpTreeLayout con y_root > y_past > y_active > y_concepts, curvas Bézier y fallback compacto sin .asis/tree.json. *No es:* No permite solapamientos ni vuelca cajas H1–H3 desordenadas.
2. **Respaldo (PRD / ADR / archivos):** packages/shared/asis-context-tree.ts · packages/shared/asis-context-tree.test.ts (Código: [`packages/shared/asis-context-tree.ts`](https://github.com/yk11-1/asis/blob/main/packages/shared/asis-context-tree.ts))
3. **Lagunas y estado Git:** Integrado en main @ 161dab659; escala a 20+ fases cerradas.
4. **Cómo sabes que funcionó:** bun test packages/shared/asis-context-tree.test.ts con prueba de 20 fases y 0 colisiones.

### Crónica GitHub y Study Drawer

**Pilar:** Método Evidencia · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`161dab659`](https://github.com/yk11-1/asis/commit/161dab659)

1. **Qué es / qué NO es:** Contrato universal .asis/tree.json con generador determinista hacia .asis/TREE.md y Study Drawer al hacer clic en cualquier nodo. *No es:* No requiere backend adicional para leer la crónica desde el repositorio.
2. **Respaldo (PRD / ADR / archivos):** .asis/tree.json · .asis/TREE.md · scripts/generate-asis-tree-md.ts (PRD: [`.asis/TREE.md`](https://github.com/yk11-1/asis/blob/main/.asis/TREE.md) · Código: [`scripts/generate-asis-tree-md.ts`](https://github.com/yk11-1/asis/blob/main/scripts/generate-asis-tree-md.ts))
3. **Lagunas y estado Git:** Integrado en main @ 161dab659.
4. **Cómo sabes que funcionó:** bun scripts/generate-asis-tree-md.ts --check en verde.

### Motor .md Único y Puerto Determinista

**Pilar:** Motor de Plan · **Fase:** Fase 2 · Motor .md + Colores R1–R4 · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`119c86e43`](https://github.com/yk11-1/asis/commit/119c86e43)

1. **Qué es / qué NO es:** Conversión automática de .html a Markdown unificado y puerto local determinista por ruta canónica (deriveDeterministicLocalPort) con soporte SSH loopback. *No es:* No sustituye los modos remotos explícitos ni el proxy en vivo.
2. **Respaldo (PRD / ADR / archivos):** packages/server/remote.ts · packages/server/annotate.ts · apps/hook/server/index.ts (Código: [`packages/server/remote.ts`](https://github.com/yk11-1/asis/blob/main/packages/server/remote.ts))
3. **Lagunas y estado Git:** Integrado en main @ 119c86e43.
4. **Cómo sabes que funcionó:** bun test packages/server/remote.test.ts en verde.

### Remarcador Acumulado R1–R4 y Espera Viva

**Pilar:** UI & Foco · **Fase:** Fase 2 · Motor .md + Colores R1–R4 · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`119c86e43`](https://github.com/yk11-1/asis/commit/119c86e43)

1. **Qué es / qué NO es:** Motor roundHighlightEngine que pinta cambios por ronda (R1–R4) con filtros de inspección y espera viva sin tapar el documento. *No es:* No altera el contenido original guardado del plan.
2. **Respaldo (PRD / ADR / archivos):** packages/ui/utils/roundHighlightEngine.ts · packages/ui/components/Viewer.tsx (Código: [`packages/ui/utils/roundHighlightEngine.ts`](https://github.com/yk11-1/asis/blob/main/packages/ui/utils/roundHighlightEngine.ts))
3. **Lagunas y estado Git:** Integrado en main @ 119c86e43.
4. **Cómo sabes que funcionó:** bun test packages/ui/utils/roundHighlightEngine.test.ts en verde.

### Unified Planner Daemon (/planner)

**Pilar:** Motor de Plan · **Fase:** Fase 3 · Unified Planner Daemon · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`12478955f`](https://github.com/yk11-1/asis/commit/12478955f)

1. **Qué es / qué NO es:** Router unificado en el listener persistente de Inbox (/planner), identidad canónica compartida entre Git worktrees enlazados, transporte SSE líder/seguidor (plannerSharedEvents) y ruta /planner en UI. *No es:* No mezcla raíces de lectura entre repositorios ni abre pestañas duplicadas cuando ya existe presencia activa.
2. **Respaldo (PRD / ADR / archivos):** packages/server/planner/router.ts · packages/server/planner/identity.ts · packages/server/planner/client.ts · packages/editor/hooks/useAsisPlanner.ts (Código: [`packages/server/planner/router.ts`](https://github.com/yk11-1/asis/blob/main/packages/server/planner/router.ts))
3. **Lagunas y estado Git:** Integrado en main @ 12478955f y bd2dbca61.
4. **Cómo sabes que funcionó:** bun run test:sandbox packages/server/planner/router.test.ts y packages/server/planner/client.test.ts en verde.

### Chapter Scrubber, Timeline y Rondas

**Pilar:** UI & Foco · **Fase:** Fase 4 · Rondas & Chapter Scrubber · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`3daca3c46`](https://github.com/yk11-1/asis/commit/3daca3c46)

1. **Qué es / qué NO es:** ChapterScrubber compacto fijo durante el scroll, Plan Timeline pineado, snapshots de rondas enlazadas a feedback y agrupación por workspace de repositorio. *No es:* No bloquea selección, Pinpoint ni arrastre sobre resaltados de ronda.
2. **Respaldo (PRD / ADR / archivos):** packages/editor/components/ChapterScrubber.tsx · packages/editor/components/AsisWorkspaceSidebar.tsx · packages/server/planner/tab-presence.ts (Código: [`packages/editor/components/ChapterScrubber.tsx`](https://github.com/yk11-1/asis/blob/main/packages/editor/components/ChapterScrubber.tsx))
3. **Lagunas y estado Git:** Integrado en main @ 3daca3c46 (junto con a39f919d0 y 11f56d4f9).
4. **Cómo sabes que funcionó:** bun test packages/editor/components/ChapterScrubber.test.tsx en verde.

### Widgets HTML/SVG Inline en Markdown

**Pilar:** UI & Foco · **Fase:** Fase 5 · Notas de Repo & Embeds HTML/SVG · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`3288a496e`](https://github.com/yk11-1/asis/commit/3288a496e)

1. **Qué es / qué NO es:** Renderizado de bloques HTML y SVG embebidos en planes Markdown dentro de iframes sandboxed con CSP estricta, sincronización de tokens semánticos del tema y anotación directa. *No es:* No ejecuta scripts sin sandbox ni omite límites de tamaño y alcance por ronda.
2. **Respaldo (PRD / ADR / archivos):** packages/core/html-embed.ts · packages/ui/components/html-embed/HtmlEmbedBlock.tsx · packages/server/planner/router.ts (Código: [`packages/ui/components/html-embed/HtmlEmbedBlock.tsx`](https://github.com/yk11-1/asis/blob/main/packages/ui/components/html-embed/HtmlEmbedBlock.tsx))
3. **Lagunas y estado Git:** Integrado en main @ 3288a496e (desde cf18581a6 y c2159858d).
4. **Cómo sabes que funcionó:** bun test packages/core/html-embed.test.ts en verde.

### Aprobación Asíncrona y Guardas 409

**Pilar:** Motor de Plan · **Fase:** Fase 6 · Lectura, Borradores & Aprobación Asíncrona · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`2ffe50fe3`](https://github.com/yk11-1/asis/commit/2ffe50fe3)

1. **Qué es / qué NO es:** Aprobaciones asíncronas incluso sin gate CLI activo (eliminando la pérdida por timeout de 6 minutos), detección de conflictos HTTP 409 y rollback limpio si falla el cambio de plan. *No es:* No permite sobrescribir silenciosamente una revisión más nueva ni cerrar un gate ajeno.
2. **Respaldo (PRD / ADR / archivos):** packages/server/planner/gate-hub.ts · packages/server/planner/store.ts · packages/editor/hooks/useAsisPlanner.ts (Código: [`packages/server/planner/gate-hub.ts`](https://github.com/yk11-1/asis/blob/main/packages/server/planner/gate-hub.ts))
3. **Lagunas y estado Git:** Integrado en main @ 2ffe50fe3, b96f5138a y ad24f61f1.
4. **Cómo sabes que funcionó:** bun run test:sandbox packages/server/planner/gate-hub.test.ts en verde.

### Notas Vivas por Repo + CLI + Merge 3-Way

**Pilar:** Método Evidencia · **Fase:** Fase 6 · Lectura, Borradores & Aprobación Asíncrona · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`c8fdab8f0`](https://github.com/yk11-1/asis/commit/c8fdab8f0)

1. **Qué es / qué NO es:** Notas conceptuales por repositorio accesibles desde AsisNotesPopover y CLI (asis notes list|add), sincronizadas en vivo vía SSE concept_notes.updated con merge 3-way ante conflictos concurrentes. *No es:* No pierde ediciones simultáneas ni resuelve rutas fuera del workspace del proyecto.
2. **Respaldo (PRD / ADR / archivos):** apps/hook/server/notes-command.ts · packages/editor/components/asis-v2/AsisNotesPopover.tsx · packages/server/planner/router.ts (Código: [`apps/hook/server/notes-command.ts`](https://github.com/yk11-1/asis/blob/main/apps/hook/server/notes-command.ts))
3. **Lagunas y estado Git:** Integrado en main @ af46a2a8d y c8fdab8f0.
4. **Cómo sabes que funcionó:** bun run test:sandbox apps/hook/server/notes-command.test.ts en verde.

### Herramientas de Lectura y Borradores por Ronda

**Pilar:** UI & Foco · **Fase:** Fase 6 · Lectura, Borradores & Aprobación Asíncrona · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`cee287134`](https://github.com/yk11-1/asis/commit/cee287134)

1. **Qué es / qué NO es:** Selector de modo de lectura (Annotate, Cursor, Highlight) en cápsula, marcas de estudio locales (AsisStudyMarks), bloques :::question y persistencia de borradores por ronda con repintado tras recarga. *No es:* No mezcla borradores entre rondas distintas ni entre planes diferentes.
2. **Respaldo (PRD / ADR / archivos):** packages/editor/components/asis-v2/AsisDecisionCapsule.tsx · packages/editor/components/asis-v2/AsisStudyMarks.tsx · packages/editor/hooks/useUnifiedDraftPersistence.ts (Código: [`packages/editor/hooks/useUnifiedDraftPersistence.ts`](https://github.com/yk11-1/asis/blob/main/packages/editor/hooks/useUnifiedDraftPersistence.ts))
3. **Lagunas y estado Git:** Integrado en main @ e413bdaf1, cee287134 y 0c0d1face.
4. **Cómo sabes que funcionó:** bun test packages/editor/hooks/useUnifiedDraftPersistence.test.ts en verde.
