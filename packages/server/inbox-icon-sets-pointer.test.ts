/**
 * A local stand-in for the icon-set pointer, manifest, names and sprites.
 * The Inbox must accept the published format and fall back to the mirror.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { creature } from "../../tests/helpers/fake-icon-set";
import { createIconSetFetcher, INBOX_ICON_SETS_POINTER_DEFAULT } from "./inbox-icon-set-fetch";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the site's pointer offers one set the Inbox can get in one click, its mirror tried when the first address fails", async () => {
  const asked: string[] = [];
  const pointer = {
    "v": 1,
    "sets": [
      {
        "id": "pokemon",
        "name": "Pokémon",
        "count": 1025,
        "manifest": "https://plannotator.ai/assets/icon-sets/v1/pokemon.json"
      }
    ]
  };
  const manifest = {
    "v": 1,
    "name": "Pokémon",
    "count": 1025,
    "icon": "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/{n}.png",
    "mirrors": [
      "https://cdn.jsdelivr.net/gh/PokeAPI/sprites@master/sprites/pokemon/{n}.png"
    ],
    "names": "https://pokeapi.co/api/v2/pokemon-species?limit=1025",
    "trim": true,
    "credit": "Sprites and names from PokeAPI (pokeapi.co), fetched by your own Inbox."
  };
  const stand = (async (input: URL | string) => {
    const url = new URL(String(input));
    asked.push(`${url.host}${url.pathname}${url.search}`);
    if (url.href === INBOX_ICON_SETS_POINTER_DEFAULT) return Response.json(pointer);
    if (url.href === pointer.sets[0]!.manifest) return Response.json(manifest);
    const at = /\/(\d+)\.png$/.exec(url.pathname);
    // The first address fails for every third icon: the mirror answers.
    if (at && Number(at[1]) % 3 === 0 && !url.host.includes("jsdelivr")) return new Response("busy", { status: 503 });
    if (at) return new Response(creature(Number(at[1])));
    if (url.search.includes("limit=")) return Response.json({ results: Array.from({ length: manifest.count }, (_, i) => ({ name: `name-${i + 1}` })) });
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-icon-set-site-")));
  roots.push(root);
  const dir = join(root, "icon-sets");
  const fetcher = createIconSetFetcher({ dir, pointer: INBOX_ICON_SETS_POINTER_DEFAULT, builtIn: new Set(), fetch: stand, classify: async () => "public", env: { ASIS_ALLOW_UPSTREAM_ICONS: "1" } });
  const offered = await fetcher.list(true);
  expect(offered).toHaveLength(1);
  expect(offered[0]).toMatchObject({ id: "pokemon", count: 1025, kind: "fetchable", get: { state: "none", have: 0 } });
  await fetcher.get("pokemon");
  await fetcher.running("pokemon");
  const listing = fetcher.listing("pokemon")!;
  expect(listing).toMatchObject({ count: 1025, get: { state: "done", have: 1025 } });
  expect(listing.icons[24]).toEqual({ id: "25", n: 25, name: "Name 25" });
  // Every address the manifest names, and nothing else: the site, the names, the pictures (and the mirror for a third).
  expect(new Set(asked.map((a) => a.split("/")[0]))).toEqual(new Set(["plannotator.ai", "pokeapi.co", "raw.githubusercontent.com", "cdn.jsdelivr.net"]));
  expect(asked.filter((a) => a.startsWith("cdn.jsdelivr.net"))).toHaveLength(341);
});
