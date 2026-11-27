import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { resolveShareConfig } from "../../shared/config";
import { createShortShareUrl, generateShareUrl, loadFromPasteId } from "./sharing";

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeEach(() => {
  const failFetch = (url: Parameters<typeof fetch>[0]) => {
    throw new Error(`Unexpected fetch: ${String(url)}`);
  };
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(failFetch, { preconnect: failFetch }),
  );
});

afterEach(() => {
  try {
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});

test("generates no share URL or paste request without explicit endpoints", async () => {
  expect(await generateShareUrl("# Plan", [])).toBeNull();
  expect(await createShortShareUrl("# Plan", [])).toBeNull();
  expect(await createShortShareUrl("# Plan", [], undefined, {
    shareBaseUrl: "https://share.internal.test",
  })).toBeNull();
  expect(await loadFromPasteId("AbCd1234")).toBeNull();
});

test("requires a custom portal or upstream opt-in to enable sharing", () => {
  const offline = { sharingEnabled: false, shareBaseUrl: undefined, pasteApiUrl: undefined };
  expect(resolveShareConfig({}, {})).toEqual(offline);
  expect(resolveShareConfig({}, { PLANNOTATOR_SHARE_URL: "https://share.plannotator.ai" })).toEqual(offline);
  expect(resolveShareConfig({}, {
    ASIS_SHARE_URL: "https://share.internal.test",
    ASIS_PASTE_URL: "https://paste.internal.test",
  })).toEqual({
    sharingEnabled: true,
    shareBaseUrl: "https://share.internal.test",
    pasteApiUrl: "https://paste.internal.test",
  });
});
