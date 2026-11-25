# Asis · Árbol de Contexto

> Repositorio: `yk11-1/asis` · Rama base: `main` · Fuente: `.asis/tree.json`

## Mapa de evolución (abajo → arriba)

```mermaid
flowchart BT
  root["Asis · main"]
  phase_sesion_1["Sesión 1 · Shell Papel Puro (✓ main @ 361b141)"]
  root --> phase_sesion_1
  phase_sesion_2["Sesión 2 · Árbol v2 & Crónica (● foco)"]
  phase_sesion_1 --> phase_sesion_2
  node_shell_papel_puro["Shell Papel Puro y Timeline · UI & Foco"]
  phase_sesion_1 --> node_shell_papel_puro
  node_motor_decision_topbar["Aprobar y Feedback en Barra Única · Motor de Plan"]
  phase_sesion_2 --> node_motor_decision_topbar
  node_ui_lienzo_sin_herramientas["Lienzo Limpio 100% Ancho · UI & Foco"]
  phase_sesion_2 --> node_ui_lienzo_sin_herramientas
  node_arbol_bottom_up["Motor Abajo → Arriba y Foco · Árbol de Contexto"]
  phase_sesion_2 --> node_arbol_bottom_up
  node_metodo_cronica_github["Crónica GitHub y Study Drawer · Método Evidencia"]
  phase_sesion_2 --> node_metodo_cronica_github
```

## Crónica de fases

| # | Fase | Estado | Fecha | Rama / Commit | Resumen y motivo si no está en main |
| - | ---- | ------ | ----- | ------------- | ----------------------------------- |
| 1 | **Sesión 1 · Shell Papel Puro** | En main ✓ | 2026-11-24 | [`main`](https://github.com/yk11-1/asis/tree/main) · [`361b1417d`](https://github.com/yk11-1/asis/commit/361b1417d) | Rail de 56 px, Review Card acoplada sobre Timeline de 204 px, Pinpoint activo por defecto y recarga v2 sin cerrar pestañas. |
| 2 | **Sesión 2 · Árbol v2 & Crónica** | En curso | 2026-11-25 | [`feat/asis-ui-fase-1`](https://github.com/yk11-1/asis/tree/feat%2Fasis-ui-fase-1) | Árbol de Contexto abajo → arriba con cápsula histórica, barra única con Aprobar integrado, Study Drawer y espejo citable .asis/TREE.md. — *Por qué no en main:* En desarrollo y validación canaria headless en worktree aislado (feat/asis-ui-fase-1) antes de revisión y merge. |

## Pilares del proyecto

- **Motor de Plan** (`motor`): Flujo de revisión real, compuerta gate, aprobación y envío de feedback sin auto-cierre.
- **UI & Foco** (`ui`): Shell Papel Puro con rail de 56 px, Review Card acoplada al Timeline y barra unificada.
- **Árbol de Contexto** (`arbol`): Mapa vivo abajo → arriba sin diagramación manual, escalable a 20+ fases.
- **Método Evidencia** (`metodo`): Crónica versionada (.asis/tree.json + .asis/TREE.md) y 4 bloques verificables por concepto.

## Fichas por concepto (Planificación Basada en Evidencia)

### Shell Papel Puro y Timeline

**Pilar:** UI & Foco · **Fase:** Sesión 1 · Shell Papel Puro · **Estado:** En main ✓ · **Rama:** `main` · **Commit:** [`361b1417d`](https://github.com/yk11-1/asis/commit/361b1417d)

1. **Qué es / qué NO es:** Interfaz Papel Puro sin header heredado, con Review Card acoplada al Timeline en Plan y modo foco minimalista. *No es:* No modifica el parser Markdown ni rompe los modos de ancho completo o lectura.
2. **Respaldo (PRD / ADR / archivos):** packages/editor/App.tsx · packages/editor/components/AsisReviewCard.tsx · packages/editor/styles/asis-shell.css (Código: [`packages/editor/styles/asis-shell.css`](https://github.com/yk11-1/asis/blob/main/packages/editor/styles/asis-shell.css))
3. **Lagunas y estado Git:** Integrado y sellado en main @ 361b1417d.
4. **Cómo sabes que funcionó:** DOM_TESTS=1 bun test packages/editor/components/AsisShell.test.tsx en verde.

### Aprobar y Feedback en Barra Única

**Pilar:** Motor de Plan · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En curso · **Rama:** `feat/asis-ui-fase-1`

> **Por qué aún no está en `main`:** Pendiente de validación visual y merge desde feat/asis-ui-fase-1.

1. **Qué es / qué NO es:** Variante horizontal placement="topbar" de AsisReviewCard integrada en .graph-topbar, conectada a /api/approve, /api/deny y /api/feedback. *No es:* No altera el comportamiento de placement="lane" ni "docked-left" en vista Plan.
2. **Respaldo (PRD / ADR / archivos):** packages/editor/components/AsisReviewCard.tsx · packages/editor/App.tsx (Código: [`packages/editor/components/AsisReviewCard.tsx`](https://github.com/yk11-1/asis/blob/feat%2Fasis-ui-fase-1/packages/editor/components/AsisReviewCard.tsx))
3. **Lagunas y estado Git:** En rama feat/asis-ui-fase-1 sin tocar endpoints del servidor de Fase 2.
4. **Cómo sabes que funcionó:** Test DOM de aprobación/feedback desde vista Árbol + captura canaria 1440×900.

### Lienzo Limpio 100% Ancho

**Pilar:** UI & Foco · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En curso · **Rama:** `feat/asis-ui-fase-1`

> **Por qué aún no está en `main`:** Pendiente de validación canaria headless y revisión de diff.

1. **Qué es / qué NO es:** Vista Árbol de ancho completo junto al rail de 56 px con una única barra superior (repo, ↗ GitHub, Foco|Todo, zoom y reviewSlot) y Study Drawer flotante. *No es:* No es un editor manual de diagramas (+ Nodo, Conectar, Eliminar, JSON o puertos data-port fueron eliminados).
2. **Respaldo (PRD / ADR / archivos):** packages/editor/components/AsisContextTreeView.tsx · packages/editor/styles/asis-shell.css (Código: [`packages/editor/components/AsisContextTreeView.tsx`](https://github.com/yk11-1/asis/blob/feat%2Fasis-ui-fase-1/packages/editor/components/AsisContextTreeView.tsx))
3. **Lagunas y estado Git:** En rama feat/asis-ui-fase-1; mantiene compatibilidad con Plan y Timeline.
4. **Cómo sabes que funcionó:** Playwright headless confirma 0 botones abstractos, 0 carril derecho y 0 bloques bajo el lienzo.

### Motor Abajo → Arriba y Foco

**Pilar:** Árbol de Contexto · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En curso · **Rama:** `feat/asis-ui-fase-1`

> **Por qué aún no está en `main`:** En rama feat/asis-ui-fase-1 hasta completar verificación integral.

1. **Qué es / qué NO es:** Motor determinista computeBottomUpTreeLayout con y_root > y_past > y_active > y_concepts, curvas Bézier centro-arriba → centro-abajo y fallback compacto sin .asis/tree.json. *No es:* No permite solapamientos ni vuelca 24 cajas H1–H3 desordenadas.
2. **Respaldo (PRD / ADR / archivos):** packages/shared/asis-context-tree.ts · packages/shared/asis-context-tree.test.ts (Código: [`packages/shared/asis-context-tree.ts`](https://github.com/yk11-1/asis/blob/feat%2Fasis-ui-fase-1/packages/shared/asis-context-tree.ts))
3. **Lagunas y estado Git:** Escala a 20+ fases cerradas en <= 8 cajas visibles en modo Foco.
4. **Cómo sabes que funcionó:** bun test packages/shared/asis-context-tree.test.ts con prueba de 20 fases y 0 colisiones.

### Crónica GitHub y Study Drawer

**Pilar:** Método Evidencia · **Fase:** Sesión 2 · Árbol v2 & Crónica · **Estado:** En curso · **Rama:** `feat/asis-ui-fase-1`

> **Por qué aún no está en `main`:** Generado en feat/asis-ui-fase-1; listo para revisión antes de entrar a main.

1. **Qué es / qué NO es:** Contrato universal .asis/tree.json con generador < 1 s hacia .asis/TREE.md (flowchart BT + tabla cronológica + fichas) y Study Drawer al hacer clic en cualquier nodo. *No es:* No requiere backend nuevo: la UI lee .asis/tree.json vía GET /api/doc existente.
2. **Respaldo (PRD / ADR / archivos):** .asis/tree.json · .asis/TREE.md · scripts/generate-asis-tree-md.ts (PRD: [`.asis/TREE.md`](https://github.com/yk11-1/asis/blob/feat%2Fasis-ui-fase-1/.asis/TREE.md) · Código: [`scripts/generate-asis-tree-md.ts`](https://github.com/yk11-1/asis/blob/feat%2Fasis-ui-fase-1/scripts/generate-asis-tree-md.ts))
3. **Lagunas y estado Git:** Alineado con Planificación Basada en Evidencia y aislado de Fase 2.
4. **Cómo sabes que funcionó:** bun scripts/generate-asis-tree-md.ts --check en verde y Study Drawer probado con Escape/X.
