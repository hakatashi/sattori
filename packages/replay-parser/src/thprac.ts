import type { ThpracReplayData } from "./types.js";

/** "PRAC" — the tag thprac uses for the chunk it appends to a replay. */
const PRAC_TAG = [0x50, 0x52, 0x41, 0x43];
const USER_TAG = [0x55, 0x53, 0x45, 0x52]; // "USER"
/** Size of a USER section header: "USER", uint32 section length, uint32 type. */
const USER_HEADER_SIZE = 12;
/** Upper bound on how many USER sections to walk, as a guard against a corrupt (cyclic-looking) chain. */
const MAX_USER_SECTIONS = 16;

function hasTagAt(data: Uint8Array, offset: number, tag: readonly number[]): boolean {
  if (offset < 0 || offset + tag.length > data.length) return false;
  return tag.every((b, i) => data[offset + i] === b);
}

function readUint32LE(data: Uint8Array, offset: number): number {
  return (data[offset]! | (data[offset + 1]! << 8) | (data[offset + 2]! << 16) | (data[offset + 3]! << 24)) >>> 0;
}

/**
 * th06 / th07 (T6RP / T7RP): thprac appends `JSON + NUL padding (to a 4-byte
 * boundary) + uint32 length + "PRAC"` to the very end of the file, after the
 * encrypted body (and recomputes the header checksum to cover it). The length
 * counts the JSON plus its padding.
 */
function findTrailingPracPayload(data: Uint8Array): Uint8Array | null {
  if (data.length < 8 || !hasTagAt(data, data.length - 4, PRAC_TAG)) return null;
  const length = readUint32LE(data, data.length - 8);
  const end = data.length - 8;
  const start = end - length;
  if (start < 0) return null;
  return data.subarray(start, end);
}

/**
 * th08 and later: the uint32 at 0x0C points to a chain of USER sections, each
 * `"USER", uint32 section length (including this 12-byte header), uint32
 * type`. The game itself writes types 0 (replay info) and 1 (comment); thprac
 * appends one more section whose type field holds `"PRAC"` instead.
 */
function findUserSectionPracPayload(data: Uint8Array): Uint8Array | null {
  if (data.length < 0x10) return null;
  let offset = readUint32LE(data, 0x0c);
  for (let i = 0; i < MAX_USER_SECTIONS; i++) {
    if (offset + USER_HEADER_SIZE > data.length || !hasTagAt(data, offset, USER_TAG)) return null;
    const length = readUint32LE(data, offset + 4);
    if (length < USER_HEADER_SIZE) return null;
    if (hasTagAt(data, offset + 8, PRAC_TAG)) {
      return data.subarray(offset + USER_HEADER_SIZE, Math.min(offset + length, data.length));
    }
    offset += length;
  }
  return null;
}

function stripTrailingNuls(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return bytes.subarray(0, end);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function integerOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/**
 * Reads the settings JSON that [thprac](https://github.com/touhouworldcup/thprac)
 * writes into a replay (its "PRAC" chunk), or returns `null` when the file
 * carries no such chunk. Works on the raw file bytes, independently of the
 * per-title decoders, and never throws: a chunk whose payload is not a valid
 * JSON object is still reported, with `raw` and the typed fields set to
 * `null`, so callers can tell "thprac data present but unreadable" apart from
 * "no thprac data".
 */
export function readThpracData(data: Uint8Array): ThpracReplayData | null {
  const magic = String.fromCharCode(...data.subarray(0, 4));
  const payload =
    magic === "T6RP" || magic === "T7RP" ? findTrailingPracPayload(data) : findUserSectionPracPayload(data);
  if (payload === null) return null;

  const text = new TextDecoder("utf-8").decode(stripTrailingNuls(payload));
  let raw: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    raw = null;
  }

  return {
    text,
    raw,
    version: stringOrNull(raw?.["version"]),
    game: stringOrNull(raw?.["game"]),
    mode: integerOrNull(raw?.["mode"]),
    stage: integerOrNull(raw?.["stage"]),
    section: integerOrNull(raw?.["section"]),
    phase: integerOrNull(raw?.["phase"]),
  };
}
