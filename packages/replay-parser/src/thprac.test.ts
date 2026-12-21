import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readThpracData } from "./thprac.js";

const FIXTURES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../test-fixtures");

function fixture(relativePath: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(FIXTURES_DIR, relativePath)));
}

function ascii(text: string): number[] {
  return Array.from(text, (c) => c.charCodeAt(0));
}

function uint32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

/** Rewrites the JSON of a fixture's trailing (th06/th07-style) PRAC chunk, keeping the layout valid. */
function withTrailingPayload(data: Uint8Array, payload: string): Uint8Array {
  const view = Buffer.from(data);
  const oldLength = view.readUInt32LE(view.length - 8);
  const body = view.subarray(0, view.length - 8 - oldLength);
  const padded = [...ascii(payload)];
  while (padded.length % 4 !== 0) padded.push(0);
  return new Uint8Array([...body, ...padded, ...uint32(padded.length), ...ascii("PRAC")]);
}

/** Overwrites the JSON of a fixture's USER-section PRAC chunk in place (same length, NUL-padded). */
function withUserSectionPayload(data: Uint8Array, payload: string): Uint8Array {
  const copy = new Uint8Array(data);
  const text = Buffer.from(data).toString("latin1");
  const start = text.indexOf("PRAC") + 4;
  const end = text.lastIndexOf("}") + 1;
  if (payload.length > end - start) throw new Error("payload too long for in-place rewrite");
  copy.fill(0, start, end);
  copy.set(ascii(payload), start);
  return copy;
}

describe("readThpracData", () => {
  it("reads the trailing chunk thprac appends to th06/th07 replays", () => {
    expect(readThpracData(fixture("th06/th6_04.rpy"))).toMatchObject({
      version: "2.3.1.1",
      game: "th06",
      mode: 1,
      stage: 5,
      section: 49,
      phase: null,
    });
    expect(readThpracData(fixture("th07/th7_01.rpy"))).toMatchObject({ game: "th07", mode: 1 });
  });

  it("reads the PRAC-typed USER section of th08 and later", () => {
    expect(readThpracData(fixture("th08/th8_04.rpy"))).toMatchObject({ game: "th08", mode: 1, stage: 4 });
    expect(readThpracData(fixture("th14/th14_06.rpy"))).toMatchObject({
      game: "th14",
      mode: 2,
      stage: null,
      section: null,
      phase: 3,
    });
  });

  it("strips the NUL padding from text and keeps the full object in raw", () => {
    const data = readThpracData(fixture("th12/th12_04.rpy"));
    expect(data?.text).toBe('{"version":"2.3.1.1","game":"th12","mode":0,"reimuADmgSrcs":[[],[],[],[],[]]}');
    expect(data?.raw).toEqual({ version: "2.3.1.1", game: "th12", mode: 0, reimuADmgSrcs: [[], [], [], [], []] });
  });

  it("returns null when there is no PRAC chunk", () => {
    expect(readThpracData(fixture("th10/th10_13.rpy"))).toBeNull();
    expect(readThpracData(fixture("th06/th6_02.rpy"))).toBeNull();
    expect(readThpracData(fixture("th07/th7_07.rpy"))).toBeNull();
    expect(readThpracData(fixture("th09/th9_03.rpy"))).toBeNull();
  });

  it("keeps the text but leaves raw and the typed fields null when the JSON is broken", () => {
    for (const data of [
      withTrailingPayload(fixture("th06/th6_04.rpy"), '{"mode":1,'),
      withUserSectionPayload(fixture("th10/th10_12.rpy"), '{"mode":1,'),
    ]) {
      expect(readThpracData(data)).toEqual({
        text: '{"mode":1,',
        raw: null,
        version: null,
        game: null,
        mode: null,
        stage: null,
        section: null,
        phase: null,
      });
    }
  });

  it("treats a JSON value that is not an object as unreadable", () => {
    const data = withUserSectionPayload(fixture("th10/th10_12.rpy"), "[1,2,3]");
    expect(readThpracData(data)).toMatchObject({ text: "[1,2,3]", raw: null, mode: null });
  });

  it("ignores fields of the wrong type", () => {
    const data = withUserSectionPayload(fixture("th10/th10_12.rpy"), '{"version":2,"mode":"1","stage":1.5}');
    expect(readThpracData(data)).toMatchObject({ version: null, mode: null, stage: null });
  });

  it("does not throw on a trailing length that points before the start of the file", () => {
    const data = new Uint8Array([...ascii("T6RP"), 0, 0, 0, 0, ...uint32(0xffffff), ...ascii("PRAC")]);
    expect(readThpracData(data)).toBeNull();
  });

  it("does not throw on a truncated or malformed USER chain", () => {
    const original = fixture("th10/th10_12.rpy");
    expect(readThpracData(original.subarray(0, original.length - 100))).not.toBeNull();
    expect(readThpracData(original.subarray(0, 0x10))).toBeNull();
    expect(readThpracData(new Uint8Array([...ascii("t10r"), 0, 0, 0, 0, 0, 0, 0, 0, ...uint32(0x10), ...ascii("USER"), ...uint32(0), 0, 0, 0, 0]))).toBeNull();
  });
});
