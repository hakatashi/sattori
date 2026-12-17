import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseReplay } from "./index.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures");

/** A real fixture with its T6RP version word (u16 at 0x04) overwritten. */
function th06WithVersionWord(fixture: string, version: number): Uint8Array {
  const data = new Uint8Array(readFileSync(join(FIXTURES, fixture)));
  data[0x04] = version & 0xff;
  data[0x05] = version >> 8;
  return data;
}

describe("parseReplay", () => {
  it("returns a too_short error for empty input", () => {
    const result = parseReplay(new Uint8Array(0));
    expect(result).toEqual({
      ok: false,
      error: { code: "too_short", message: expect.any(String) },
    });
  });

  it("returns a too_short error for input shorter than the magic header", () => {
    const result = parseReplay(Uint8Array.from([0x54, 0x37]));
    expect(result.ok).toBe(false);
  });

  it("returns an unknown_magic error for unrecognized headers", () => {
    const result = parseReplay(Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x04]));
    expect(result).toEqual({
      ok: false,
      error: { code: "unknown_magic", message: expect.any(String) },
    });
  });

  it("returns a corrupt error (never throws) for a truncated but recognizable T7RP file", () => {
    const magic = Uint8Array.from([0x54, 0x37, 0x52, 0x50]); // "T7RP"
    expect(() => parseReplay(magic)).not.toThrow();
    const result = parseReplay(magic);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("corrupt");
    }
  });

  it("reports the magic alongside a corrupt error", () => {
    const result = parseReplay(Uint8Array.from([0x54, 0x37, 0x52, 0x50]));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.magic).toBe("T7RP");
      expect(result.error.formatVersion).toBeUndefined();
    }
  });

  it("returns unknown_version (not corrupt) for a T6RP version word it does not know", () => {
    // 0x0201 = a hypothetical future New Classic build.
    const result = parseReplay(th06WithVersionWord("th06nc/th6_39.rpy", 0x0201));
    expect(result).toEqual({
      ok: false,
      error: { code: "unknown_version", message: expect.any(String), magic: "T6RP", formatVersion: 0x0201 },
    });
  });

  it.each([0x0100, 0x0101])("still parses version word 0x%s as the original th06", (version) => {
    const result = parseReplay(th06WithVersionWord("th06/th6_02.rpy", version));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.replay.game).toBe("th06");
      expect(result.replay.formatVersion).toBe(version);
    }
  });
});
