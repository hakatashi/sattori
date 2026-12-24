import { ByteReader } from "../byte-reader.js";
import { localizeCharacterName } from "../character-names.js";
import { readBufferedUint32LE } from "../lzss.js";
import { readModernUserdata } from "../userdata.js";
import { emptySplit, normalizeText, resourceCount, toStageEndScores, type DecodedReplay, type ReplayStageSplit } from "../types.js";
import { REPLAY_GAME_TITLES } from "../game-ids.js";
import { DATE_TOKENS_YMD_HM, parseDateComponents } from "../date-format.js";
import { decodeModernBody, RECORDED_AT_OFFSET_12BYTE_NAME } from "./modern-body.js";

interface Th10StageSize {
  frameCount: number;
  dataSize: number;
}

/**
 * How many times over th10 has counted a stage's frames, or null when the
 * stored count is not a whole multiple of what the stage data holds.
 *
 * Each frame takes 6 bytes of input, followed by one fps byte per 30 frames, so
 * the data length gives the true frame count. When the same play is saved to a
 * replay again, th10 adds every stage's frame count to itself once more without
 * resetting it, leaving the data untouched (Issue #486,
 * docs/research/2026-12-24-replay-desync-survey.md §3).
 */
function stageSaveCount({ frameCount, dataSize }: Th10StageSize): number | null {
  const realFrameCount = Math.round(dataSize / (6 + 1 / 30));
  const saveCount = frameCount / realFrameCount;
  return Number.isInteger(saveCount) && saveCount >= 1 ? saveCount : null;
}

/**
 * `ParsedReplay.saveCount` of a th10 replay. Every save inflates all stages
 * alike, so stages that disagree mean the file is something else: null.
 */
export function th10SaveCount(stages: readonly Th10StageSize[]): number | null {
  const counts = stages.map(stageSaveCount);
  return counts.every((count) => count === counts[0]) ? (counts[0] ?? null) : null;
}

/** t10r (東方風神録, MoF) decoder. Ported from Read_t10r in threplay. */
export function parseTh10(original: Uint8Array): DecodedReplay {
  const decodedata = decodeModernBody(
    original,
    { blockSize: 0x400, base: 0xaa, add: 0xe1 },
    { blockSize: 0x80, base: 0x3d, add: 0x7a },
  );

  const splits: ReplayStageSplit[] = [];
  let stageOffset = 0x64;
  const stageSizes: Th10StageSize[] = [];
  const stageCount = Math.min(decodedata[0x4c] ?? 0, 6);
  for (let i = 0; i < stageCount; i++) {
    const split = emptySplit();
    split.stage = decodedata[stageOffset] ?? null;
    split.score = readBufferedUint32LE(decodedata, stageOffset + 0xc) * 10;
    split.power = (0.05 * readBufferedUint32LE(decodedata, stageOffset + 0x10)).toFixed(2);
    split.piv = readBufferedUint32LE(decodedata, stageOffset + 0x14);
    split.lives = resourceCount(decodedata[stageOffset + 0x1c] ?? 0);
    split.graze = 0;
    // threplay's Read_t10r did not extract the bomb count and always returned "0".
    // Since that is not real data, this package returns null to indicate it cannot be obtained.
    split.bombs = null;
    // stageOffset+0x4 is the per-stage frame count (unused by threplay, but
    // read by threp's own th10.cpp when it walks the same stage blocks).
    const stageFrameCount = readBufferedUint32LE(decodedata, stageOffset + 0x4);
    const stageDataSize = readBufferedUint32LE(decodedata, stageOffset + 0x8);
    split.frameCount = stageFrameCount;
    splits.push(split);
    stageSizes.push({ frameCount: stageFrameCount, dataSize: stageDataSize });
    stageOffset += stageDataSize + 0x1c4;
  }

  // Without a single multiple for the whole file, the counts stay as stored.
  const saveCount = th10SaveCount(stageSizes);
  let frameCount = 0;
  for (const split of splits) {
    split.frameCount = (split.frameCount ?? 0) / (saveCount ?? 1);
    frameCount += split.frameCount;
  }

  const reader = new ByteReader(original);
  const userdata = readModernUserdata(reader);
  toStageEndScores(splits, userdata.score);
  const character = normalizeText(userdata.character);
  const { ja: characterNameJa, en: characterNameEn } = localizeCharacterName("th10", character);

  return {
    game: "th10",
    gameTitle: REPLAY_GAME_TITLES.th10,
    formatVersion: null,
    player: normalizeText(userdata.name),
    date: normalizeText(userdata.date),
    parsedDate: parseDateComponents(normalizeText(userdata.date), DATE_TOKENS_YMD_HM),
    recordedAt: readBufferedUint32LE(decodedata, RECORDED_AT_OFFSET_12BYTE_NAME),
    character,
    characterNameJa,
    characterNameEn,
    difficulty: normalizeText(userdata.difficulty),
    stage: normalizeText(userdata.stage),
    score: userdata.score,
    cleared: userdata.stage.includes("Clear"),
    loadout: null,
    splits,
    frameCount: stageCount > 0 ? frameCount : null,
    saveCount,
  };
}
