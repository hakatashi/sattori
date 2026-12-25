import type { ParsedDate } from "./date-format.js";
import type { ReplayGameId } from "./game-ids.js";

export type { ParsedDate } from "./date-format.js";

/**
 * A resource count made up of a "whole unit count" plus "fragments toward the
 * next unit," as used for lives, bombs, etc. `pieces`/`maxPieces` are null for
 * games without a fragment system, or when the data cannot be obtained for
 * that game.
 *
 * Exception: th128 (妖精大戦争, GFW) uses this field as a percentage gauge —
 * `count` holds the percentage (0-100+), `maxPieces` is always 100, and
 * `pieces` is always null (see the comments in that file).
 */
export interface ReplayResourceCount {
  /** The whole unit count (or a percentage, for th128 only). */
  count: number;
  /** Number of fragments collected toward the next unit. */
  pieces: number | null;
  /** The fragment maximum (denominator). Null if it cannot be determined. */
  maxPieces: number | null;
}

/**
 * A value inside `ReplayStageSplit.additional`. Most titles only need a
 * scalar or a list (`{ ufoColors: ["Red", "None", "None"] }` for th12,
 * `{ cards: [...] }` for th18), but a title may also use a flat record when
 * the values are a fixed set of *named* slots rather than an ordered list —
 * th20's `stones`, whose four entries are per-colour and whose order would
 * otherwise have to be documented separately (see `src/games/th20.ts`).
 */
export type ReplayStageSplitExtra = number | string | (number | string)[] | Record<string, number>;

/**
 * A single named slot in a game's pre-run equipment/loadout customization
 * (e.g. th20's 4-slot 石 choice: main/diffusion/focus/support). This is
 * deliberately generic rather than th20-specific: other titles let the player
 * customize their starting loadout before a run too (弾幕アマノジャク's support
 * cards, 東方虹龍洞's 換装 gadgets) and could populate the same shape once
 * their own equipment-select data is reverse-engineered, without needing a
 * new per-title type. A *loadout* slot is chosen once before the run and
 * fixed for its whole duration — contrast with per-stage state that can
 * change as the run progresses (e.g. th18's `additional.cards`), which
 * belongs on `ReplayStageSplit` instead, not here.
 */
export interface ReplayLoadoutSlot {
  /** Stable per-title identifier for the slot (e.g. `"main"`, `"diffusion"`). */
  slot: string;
  /** Raw index/id as stored in the replay, if the game encodes the choice that way. */
  index: number | null;
  /** Resolved display name for the equipped item, or null if unrecognized or nothing is equipped. */
  name: string | null;
}

/**
 * A per-stage record. Games track different fields, so fields not tracked by
 * a given game are null.
 */
export interface ReplayStageSplit {
  /**
   * Stage number (null if it cannot be determined).
   *
   * Every per-stage value below except `score` and `frameCount` is the one at
   * the *start* of the stage.
   */
  stage: number | null;
  /**
   * Score at the *end* of the stage, as shown on the "Stage N" line of the
   * game's replay selection screen. Null for the last split of a th09 story
   * replay (the file holds no total score) and for th09 VS matches.
   */
  score: number | null;
  /** Power (kept as a string since notation differs by game, e.g. "1.00", "128"). */
  power: string | null;
  /** Game-specific score metric such as PIV (Point of Item Value). */
  piv: number | null;
  /** Lives. */
  lives: ReplayResourceCount | null;
  /** Bomb count. */
  bombs: ReplayResourceCount | null;
  /** Graze count. */
  graze: number | null;
  /**
   * Game-specific extra info such as UFO color, trance, season, etc. Key
   * names and value shapes differ by game (see the comments in each game's
   * decoder implementation). Null for games without such data.
   */
  additional: Record<string, ReplayStageSplitExtra> | null;
  /**
   * Number of in-game frames played during this stage/segment (i.e. from
   * this checkpoint up to the next one, or to the end of the replay for the
   * last split). See `ParsedReplay.frameCount` for the fixed-60fps
   * conversion to seconds and the games this is currently populated for.
   * Null for games where this package does not (yet) know how to locate the
   * per-frame input log.
   */
  frameCount: number | null;
}

/**
 * The full set of information extractable from a `.rpy` file. `ReplayInfo` in
 * `packages/shared` corresponds to a subset of this type (only the fields
 * needed for Sattori's recording metadata display).
 */
export interface ParsedReplay {
  game: ReplayGameId;
  gameTitle: string;
  /**
   * The raw format/version byte read from the header (its meaning and offset
   * differ by game). Can be used as a clue to identify replays recorded with
   * an incompatible version of the original game (used by Sattori for #16
   * detection). Null for games where this cannot be determined.
   */
  formatVersion: number | null;
  player: string | null;
  /** Recording date/time, kept verbatim as it appears in the source data (e.g. "25/12/31"). */
  date: string | null;
  /**
   * `date` broken down into individual numeric components (year/month/day/
   * time), so callers don't need to know each title's specific format (see
   * `date-format.ts`) to interpret it. `null` when `date` itself is `null`
   * or doesn't match that title's expected format.
   */
  parsedDate: ParsedDate | null;
  /**
   * The same recording moment as `date`, but as a raw Unix epoch (seconds,
   * UTC) read from a second, independent timestamp field embedded in the
   * decompressed body — available for th10-th18 (see
   * `RECORDED_AT_OFFSET_12BYTE_NAME`/`_16BYTE_NAME` in `games/modern-body.ts`
   * for offsets, field-width caveats, and cross-validation against real
   * replays) and for th20 (`RECORDED_AT_OFFSET` in `games/th20.ts`, whose
   * body header lays the surrounding fields out differently). Unlike `date`,
   * this always carries the full 4-digit year and
   * (for these titles) second-level precision rather than `date`'s minute
   * resolution — but it is still just the recording PC's system clock, so
   * it carries the same "only as correct as that clock/timezone" caveat.
   * `null` for every other title.
   */
  recordedAt: number | null;
  character: string | null;
  /**
   * Japanese display name for `character` (e.g. `character: "ReimuA"` →
   * `characterNameJa: "霊符"` for th06), looked up via `localizeCharacterName`
   * in `character-names.ts`. `null` when `character` is `null` or doesn't
   * match any known raw form for that game (see that file for sourcing and
   * per-game caveats).
   */
  characterNameJa: string | null;
  /** English display name for `character`, same lookup/caveats as `characterNameJa`. */
  characterNameEn: string | null;
  difficulty: string | null;
  /** The reached/recorded stage or scene notation (e.g. "Stage 6", "Extra"). */
  stage: string | null;
  score: number | null;
  /**
   * True/false only when a full clear (equivalent to "Player Wins") could be
   * detected. Null for games/replay types with no way to determine this.
   */
  cleared: boolean | null;
  /**
   * Pre-run equipment/loadout customization, as an ordered list of named
   * slots (see `ReplayLoadoutSlot`). `null` for games with no such concept,
   * or where this package does not (yet) know how to read it. Currently
   * populated only for th20 (its 4-slot 石 choice); see `games/th20.ts`.
   */
  loadout: ReplayLoadoutSlot[] | null;
  /** Per-stage records (empty array for games where this cannot be determined). */
  splits: ReplayStageSplit[];
  /**
   * Total number of in-game frames the replay plays back (all recorded
   * stages/segments summed). The main-series games run gameplay logic at a
   * fixed 60 frames/sec, so dividing by 60 gives the playback duration in
   * seconds. This is the number of frames recorded in the input log (for a
   * re-saved th10 replay, not the inflated count in the file; see
   * `saveCount`), and does not include any recording-pipeline overhead (menu automation,
   * end-of-replay detection lag, etc.) on top of that.
   * Null for games/replay types where this package does not (yet) know how
   * to locate the per-frame input log.
   */
  frameCount: number | null;
  /**
   * How many times this play had been saved as a replay when the file was
   * written: 1 for a normal replay, 2 or more for a re-save. Only th10 records
   * it (indirectly): its re-saves multiply the stored per-stage frame counts, a
   * game bug that can also desync playback. `frameCount` and
   * `splits[].frameCount` are already corrected. Null for every other title,
   * and for a th10 file whose counts are not the same whole multiple of the
   * stage data in every stage (those counts are reported as stored).
   */
  saveCount: number | null;
  /**
   * The settings JSON that [thprac](https://github.com/touhouworldcup/thprac)
   * (a third-party practice tool) wrote into this replay, or `null` when the
   * file carries none. See `ThpracReplayData` and `thprac.ts`.
   */
  thprac: ThpracReplayData | null;
}

/**
 * What a per-title decoder (`games/*.ts`) returns: everything in
 * `ParsedReplay` except the title-independent fields that `parseReplay()`
 * fills in afterwards from the raw file bytes. `saveCount` may be left out by
 * decoders of titles that cannot tell. Internal to this package.
 */
export type DecodedReplay = Omit<ParsedReplay, "thprac" | "saveCount"> & Partial<Pick<ParsedReplay, "saveCount">>;

/**
 * The thprac "PRAC" chunk of a replay, exposed as raw values. thprac writes
 * it when a replay is saved with thprac attached, in two situations:
 *
 * - The player used one of thprac's own practice modes (`mode >= 1`, e.g.
 *   starting mid-stage with chosen lives/power, or a later phase of a spell
 *   in spell practice). thprac re-applies these settings when it plays the
 *   replay back; the unmodified game ignores the chunk.
 * - `mode: 0`: auxiliary data thprac uses to work around in-game replay
 *   desync bugs (th12 Reimu A, th13 Marisa, and always for th20).
 *
 * This package does not judge what a given value means for playback; it only
 * reports what is stored.
 */
export interface ThpracReplayData {
  /** The JSON text as stored in the file (trailing NUL padding removed). */
  text: string;
  /** `text` parsed as a JSON object, or `null` if it is not a valid JSON object. */
  raw: Record<string, unknown> | null;
  /** `raw.version`: the thprac version that wrote the chunk (e.g. `"2.3.1.1"`). */
  version: string | null;
  /** `raw.game`: thprac's game identifier (e.g. `"th10"`). */
  game: string | null;
  /** `raw.mode`: `0` for non-practice auxiliary data, `1` or more for one of thprac's practice modes. */
  mode: number | null;
  /** `raw.stage`: the starting stage, counted from 0 as thprac stores it (`5` is Stage 6). */
  stage: number | null;
  /** `raw.section`: index into thprac's per-title section list (its `th_sections_t` enum, counted from 1). */
  section: number | null;
  /** `raw.phase`: the chosen phase of a section or spell, when thprac stored one. */
  phase: number | null;
}

export type ReplayParseErrorCode =
  /** The file is too short to even read the magic bytes. */
  | "too_short"
  /** The first 4 bytes don't match any known Touhou replay magic. */
  | "unknown_magic"
  /** The magic is a known format, but the data that follows is invalid and cannot be safely parsed further. */
  | "corrupt"
  /**
   * The magic is a known format, but its version identifier is one this
   * package doesn't recognize — typically a replay saved by a game update
   * released after this package version. Currently only reported for T6RP
   * (th06 / th06c / th06nc), whose version word decides the layout.
   */
  | "unknown_version";

export interface ReplayParseError {
  code: ReplayParseErrorCode;
  message: string;
  /**
   * The 4-byte magic, when it is a known replay magic (i.e. for `corrupt`
   * and `unknown_version`). Absent for `too_short`/`unknown_magic`, so an
   * arbitrary non-replay file's leading bytes are never echoed back.
   */
  magic?: string;
  /** The unrecognized version identifier. Present only for `unknown_version`. */
  formatVersion?: number;
}

export type ReplayParseResult = { ok: true; replay: ParsedReplay } | { ok: false; error: ReplayParseError };

/** Strips padding whitespace from fixed-length fields. An empty string is treated as null. */
export function normalizeText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function emptySplit(): ReplayStageSplit {
  return {
    stage: null,
    score: null,
    power: null,
    piv: null,
    lives: null,
    bombs: null,
    graze: null,
    additional: null,
    frameCount: null,
  };
}

/**
 * For th09 and later, whose stage records hold the score at the *start* of the
 * stage: rewrites `splits[].score` to the score at the *end* of it, which is
 * what the game's replay selection screen shows. A stage ends on the score the
 * next split starts with ("next" by position — th128's stage ids are not
 * consecutive), and the last one on `finalScore`. Pass `null` for the latter
 * when the file has no total score, or when `splits` is not known to reach the
 * end of the run.
 */
export function toStageEndScores(splits: ReplayStageSplit[], finalScore: number | null): void {
  splits.forEach((split, i) => {
    const next = splits[i + 1];
    split.score = next === undefined ? finalScore : next.score;
  });
}

export function resourceCount(count: number, pieces: number | null = null, maxPieces: number | null = null): ReplayResourceCount {
  return { count, pieces, maxPieces };
}
