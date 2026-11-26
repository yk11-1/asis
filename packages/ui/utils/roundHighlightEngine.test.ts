import { describe, expect, test } from "bun:test";
import { parseMarkdownToBlocks } from "./parser";
import {
  computeRoundHighlights,
  isRoundHighlightVisible,
  roundPaletteIndex,
  splitSegmentsByParagraphs,
  tokenizeMarkdownInline,
} from "./roundHighlightEngine";

describe("roundHighlightEngine", () => {
  test("returns empty highlights when fewer than 2 snapshots exist", () => {
    const v1 = "# Plan\n\nTexto inicial.\n";
    expect(computeRoundHighlights([], v1).rounds).toEqual([]);
    expect(computeRoundHighlights([{ version: 1, plan: v1 }], v1).rounds).toEqual([]);
    expect(computeRoundHighlights([{ version: 1, plan: v1 }], v1).byBlockId.size).toBe(0);
  });

  test("roundPaletteIndex cycles 1..4 cleanly (blue, green, amber, violet)", () => {
    expect(roundPaletteIndex(1)).toBe(1);
    expect(roundPaletteIndex(2)).toBe(2);
    expect(roundPaletteIndex(3)).toBe(3);
    expect(roundPaletteIndex(4)).toBe(4);
    expect(roundPaletteIndex(5)).toBe(1);
    expect(roundPaletteIndex(6)).toBe(2);
  });

  test("isRoundHighlightVisible honors all, clean, and specific round filters", () => {
    expect(isRoundHighlightVisible(1, "all")).toBe(true);
    expect(isRoundHighlightVisible(2, "all")).toBe(true);
    expect(isRoundHighlightVisible(1, "clean")).toBe(false);
    expect(isRoundHighlightVisible(2, "clean")).toBe(false);
    expect(isRoundHighlightVisible(1, 1)).toBe(true);
    expect(isRoundHighlightVisible(2, 1)).toBe(false);
    expect(isRoundHighlightVisible(2, 2)).toBe(true);
  });

  test("tokenizeMarkdownInline preserves exact source bytes and keeps code, links, and bold atomic", () => {
    const line =
      "Convierte **Ronda 1 (`R1`):** cualquier `.html` al motor `.md` con [guía](https://example.com) y **negrita clara**.";
    const tokens = tokenizeMarkdownInline(line);
    expect(tokens.join("")).toBe(line);
    expect(tokens).toContain("**Ronda 1 (`R1`):**");
    expect(tokens).toContain("`.html`");
    expect(tokens).toContain("`.md`");
    expect(tokens).toContain("[guía](https://example.com)");
    expect(tokens).toContain("**negrita clara**");
  });

  test("v1 -> v2 marks partial phrase change inline as R1 and brand-new blocks as whole-block R1, dropping deletions cleanly", () => {
    const v1 = [
      "# Plan Base",
      "",
      "El plan se abre en una pestaña nueva cada vez que el agente responde y se revisa desde un servidor compartido.",
      "",
      "Este párrafo viejo será eliminado por completo.",
    ].join("\n");

    const v2 = [
      "# Plan Base",
      "",
      "El plan se abre en una pestaña nueva cada vez que el agente responde y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.",
      "",
      "## Nueva sección en Ronda 1",
      "",
      "- Ítem nuevo agregado en R1",
    ].join("\n");

    const blocks = parseMarkdownToBlocks(v2);
    const result = computeRoundHighlights(
      [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: 1 },
      ],
      v2,
      blocks,
    );

    expect(result.rounds).toEqual([1]);

    // Unchanged heading has no highlight
    const h1 = blocks[0];
    expect(result.byBlockId.has(h1.id)).toBe(false);

    // Partially modified paragraph has inline segments, NOT wholeBlockRound
    const para = blocks[1];
    const paraHl = result.byBlockId.get(para.id);
    expect(paraHl).toBeDefined();
    expect(paraHl?.wholeBlockRound).toBeNull();
    expect(paraHl?.rounds).toEqual([1]);
    expect(paraHl?.segments?.map((s) => s.text).join("")).toBe(para.content);

    const r1Texts = (paraHl?.segments ?? [])
      .filter((s) => s.round === 1)
      .map((s) => s.text)
      .join(" ");
    expect(r1Texts).toContain("corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo");
    // Deleted old text is completely absent (no red strikethrough)
    expect(paraHl?.segments?.map((s) => s.text).join("")).not.toContain("servidor compartido");

    // Brand-new heading and list item are whole-block R1
    const newHeading = blocks[2];
    const newListItem = blocks[3];
    expect(result.byBlockId.get(newHeading.id)?.wholeBlockRound).toBe(1);
    expect(result.byBlockId.get(newListItem.id)?.wholeBlockRound).toBe(1);
    // Deleted paragraph does not exist in v2 blocks
    expect(blocks.some((b) => b.content.includes("párrafo viejo"))).toBe(false);
  });

  test("v1 -> v2 -> v3 preserves R1 highlights when R2 arrives on the same paragraph and across blocks", () => {
    const v1 = [
      "# Plan Único",
      "",
      "El plan se abre en una pestaña nueva cada vez que el agente responde y se revisa desde un servidor compartido.",
    ].join("\n");

    const v2 = [
      "# Plan Único",
      "",
      "El plan se abre en una pestaña nueva cada vez que el agente responde y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.",
      "",
      "Bloque completo nacido en R1.",
    ].join("\n");

    const v3 = [
      "# Plan Único",
      "",
      "El plan se actualiza solo en la misma pestaña sin tapar la lectura y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.",
      "",
      "Bloque completo nacido en R1.",
      "",
      "Bloque completo nacido en R2.",
    ].join("\n");

    const blocks = parseMarkdownToBlocks(v3);
    const result = computeRoundHighlights(
      [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: 1 },
        { version: 3, plan: v3, round: 2 },
      ],
      v3,
      blocks,
    );

    expect(result.rounds).toEqual([1, 2]);

    // Same paragraph preserves R1 AND adds R2
    const paraHl = result.byBlockId.get(blocks[1].id);
    expect(paraHl).toBeDefined();
    expect(paraHl?.wholeBlockRound).toBeNull();
    expect(paraHl?.rounds).toEqual([1, 2]);
    expect(paraHl?.segments?.map((s) => s.text).join("")).toBe(blocks[1].content);

    const r1Part = (paraHl?.segments ?? [])
      .filter((s) => s.round === 1)
      .map((s) => s.text)
      .join(" ");
    const r2Part = (paraHl?.segments ?? [])
      .filter((s) => s.round === 2)
      .map((s) => s.text)
      .join(" ");

    expect(r1Part).toContain("corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo");
    expect(r2Part).toContain("actualiza solo en la misma");
    expect(r2Part).toContain("sin tapar la lectura");

    // Block added in R1 stays R1; block added in R2 is R2
    expect(result.byBlockId.get(blocks[2].id)?.wholeBlockRound).toBe(1);
    expect(result.byBlockId.get(blocks[3].id)?.wholeBlockRound).toBe(2);
  });

  test("v1 -> v2 -> v3 -> v4 -> v5 accumulates all 4 rounds cleanly with inline code preserved", () => {
    const v1 =
      "El plan se abre en una pestaña nueva cada vez que el agente responde y se revisa desde un servidor compartido.";
    const v2 =
      "El plan se abre en una pestaña nueva cada vez que el agente responde y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.";
    const v3 =
      "El plan se actualiza solo en la misma pestaña sin tapar la lectura y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.";
    const v4 =
      "El plan se actualiza solo en la misma pestaña sin tapar la lectura, usa siempre el mismo puerto local del archivo y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.";
    const v5 =
      "El plan se actualiza solo en la misma pestaña sin tapar la lectura, usa siempre el mismo puerto local del archivo, convierte cualquier `.html` al mismo motor `.md` y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.";

    const blocks = parseMarkdownToBlocks(v5);
    const result = computeRoundHighlights(
      [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: 1 },
        { version: 3, plan: v3, round: 2 },
        { version: 4, plan: v4, round: 3 },
        { version: 5, plan: v5, round: 4 },
      ],
      v5,
      blocks,
    );

    expect(result.rounds).toEqual([1, 2, 3, 4]);
    const hl = result.byBlockId.get(blocks[0].id);
    expect(hl).toBeDefined();
    expect(hl?.wholeBlockRound).toBeNull();
    expect(hl?.rounds).toEqual([1, 2, 3, 4]);
    expect(hl?.segments?.map((s) => s.text).join("")).toBe(blocks[0].content);

    const byRound = (r: number) =>
      (hl?.segments ?? [])
        .filter((s) => s.round === r)
        .map((s) => s.text)
        .join(" ");

    expect(byRound(1)).toContain("corre 100% local en la compu de cada usuario");
    expect(byRound(2)).toContain("actualiza solo en la misma");
    expect(byRound(3)).toContain("usa siempre el mismo puerto local del archivo");
    expect(byRound(4)).toContain("convierte cualquier `.html` al mismo motor `.md`");
  });

  test("extending a block born in R1 during R2 transitions to mixed inline R1 + R2 segments", () => {
    const v1 = "# Título\n";
    const v2 = "# Título\n\nPrimera frase nacida en ronda uno.\n";
    const v3 = "# Título\n\nPrimera frase nacida en ronda uno. Segunda frase añadida en ronda dos.\n";

    const blocks = parseMarkdownToBlocks(v3);
    const result = computeRoundHighlights(
      [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: 1 },
        { version: 3, plan: v3, round: 2 },
      ],
      v3,
      blocks,
    );

    const paraHl = result.byBlockId.get(blocks[1].id);
    expect(paraHl?.wholeBlockRound).toBeNull();
    expect(paraHl?.rounds).toEqual([1, 2]);
    const r1 = (paraHl?.segments ?? []).filter((s) => s.round === 1).map((s) => s.text).join("");
    const r2 = (paraHl?.segments ?? []).filter((s) => s.round === 2).map((s) => s.text).join("");
    expect(r1).toContain("Primera frase nacida en ronda uno.");
    expect(r2).toContain("Segunda frase añadida en ronda dos.");
  });

  test("splitSegmentsByParagraphs splits multi-paragraph segments cleanly", () => {
    const paras = splitSegmentsByParagraphs([
      { text: "Uno ", round: null },
      { text: "nuevo\n\nDos", round: 1 },
      { text: " final", round: 2 },
    ]);
    expect(paras).toEqual([
      [
        { text: "Uno ", round: null },
        { text: "nuevo", round: 1 },
      ],
      [
        { text: "Dos", round: 1 },
        { text: " final", round: 2 },
      ],
    ]);
  });

  test("R7.1: revisions without confirmed feedback round (null or omitted) render completely clean", () => {
    const v1 = "# Plan\n\nVersión uno.\n";
    const v2 = "# Plan\n\nVersión dos con edición ordinaria.\n";
    const v3 = "# Plan\n\nVersión tres con otro bloque.\n\n## Sección v3\n\nTexto v3.\n";
    const v4 = "# Plan\n\nVersión cuatro sin feedback previo.\n\n## Sección v3\n\nTexto v4 actualizado.\n\n## Sección v4\n\nNuevo bloque limpio.\n";

    const blocks = parseMarkdownToBlocks(v4);
    const withNulls = computeRoundHighlights(
      [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: null },
        { version: 3, plan: v3, round: null },
        { version: 4, plan: v4, round: null },
      ],
      v4,
      blocks,
    );
    expect(withNulls.rounds).toEqual([]);
    expect(withNulls.byBlockId.size).toBe(0);

    const withOmittedAndInvalid = computeRoundHighlights(
      [
        { version: 1, plan: v1 },
        { version: 2, plan: v2, round: 0 },
        { version: 3, plan: v3, round: -1 },
        { version: 4, plan: v4, round: 1.5 },
      ],
      v4,
      blocks,
    );
    expect(withOmittedAndInvalid.rounds).toEqual([]);
    expect(withOmittedAndInvalid.byBlockId.size).toBe(0);
  });

  test("R7.1: ordinary revision (round: null) enters clean while preserving surviving prior round highlights", () => {
    const v1 = [
      "# Plan",
      "",
      "Párrafo base con frase original.",
    ].join("\n");

    const v2 = [
      "# Plan",
      "",
      "Párrafo base con frase corregida en ronda uno.",
      "",
      "Bloque entero nacido en R1.",
    ].join("\n");

    // Ordinary revision without feedback: adds a new block and edits part of the R1 block
    const v3 = [
      "# Plan",
      "",
      "Párrafo base con frase corregida en ronda uno.",
      "",
      "Bloque entero nacido en R1. Nota ordinaria agregada sin feedback.",
      "",
      "Sección nueva ordinaria sin feedback.",
    ].join("\n");

    // Confirmed R2 revision after the ordinary revision
    const v4 = [
      "# Plan",
      "",
      "Párrafo base con frase corregida en ronda uno.",
      "",
      "Bloque entero nacido en R1. Nota ordinaria agregada sin feedback.",
      "",
      "Sección nueva ordinaria sin feedback.",
      "",
      "Cambio puntual confirmado en R2.",
    ].join("\n");

    const blocks = parseMarkdownToBlocks(v4);
    const result = computeRoundHighlights(
      [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: 1 },
        { version: 3, plan: v3, round: null },
        { version: 4, plan: v4, round: 2 },
      ],
      v4,
      blocks,
    );

    expect(result.rounds).toEqual([1, 2]);

    // First paragraph keeps its inline R1 highlight untouched
    const p1 = result.byBlockId.get(blocks[1].id);
    expect(p1?.rounds).toEqual([1]);
    const p1R1 = (p1?.segments ?? []).filter((s) => s.round === 1).map((s) => s.text).join(" ");
    expect(p1R1).toContain("corregida en ronda uno");

    // Block born in R1 and partially edited in ordinary v3: surviving R1 sentence keeps R1, ordinary addition is clean (round: null)
    const p2 = result.byBlockId.get(blocks[2].id);
    expect(p2?.wholeBlockRound).toBeNull();
    expect(p2?.rounds).toEqual([1]);
    const p2R1 = (p2?.segments ?? []).filter((s) => s.round === 1).map((s) => s.text).join("");
    const p2Clean = (p2?.segments ?? []).filter((s) => s.round === null).map((s) => s.text).join("");
    expect(p2R1).toContain("Bloque entero nacido en R1.");
    expect(p2Clean).toContain("Nota ordinaria agregada sin feedback.");

    // Brand-new block from ordinary v3 stays completely clean
    expect(result.byBlockId.has(blocks[3].id)).toBe(false);

    // Brand-new block from confirmed v4 is whole-block R2
    expect(result.byBlockId.get(blocks[4].id)?.wholeBlockRound).toBe(2);
  });
});
