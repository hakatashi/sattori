/**
 * An unrecoverable problem encountered while reading a replay (corrupted file,
 * invalid offset, etc.). Thrown only inside decoders and always caught at the
 * parseReplay() boundary, where it is converted to a ReplayParseError. This
 * exception never escapes to callers.
 */
export class ReplayCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayCorruptError";
  }
}

/**
 * The magic is recognized, but the version identifier that follows it (for
 * T6RP, the `u16` at 0x04) is not one this package knows how to lay out —
 * almost always a replay saved by a game update newer than this package.
 * Converted to the `unknown_version` error code at the parseReplay()
 * boundary. Kept separate from `ReplayCorruptError` so that callers can tell
 * "this file is damaged" apart from "this file is fine, the parser is just
 * out of date" (Issue #469).
 */
export class ReplayUnknownVersionError extends Error {
  constructor(
    message: string,
    readonly formatVersion: number,
  ) {
    super(message);
    this.name = "ReplayUnknownVersionError";
  }
}
