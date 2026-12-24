import { ByteReader } from "../byte-reader.js";
import { localizeCharacterName } from "../character-names.js";
import { readBufferedUint32LE } from "../lzss.js";
import { readModernUserdata } from "../userdata.js";
import { emptySplit, normalizeText, resourceCount, toStageEndScores, type DecodedReplay, type ReplayStageSplit } from "../types.js";
import { REPLAY_GAME_TITLES } from "../game-ids.js";
import { DATE_TOKENS_YMD_HM, parseDateComponents } from "../date-format.js";
import { decodeModernBody, RECORDED_AT_OFFSET_12BYTE_NAME } from "./modern-body.js";

/** t15r (東方紺珠伝, LoLK) decoder. Ported from Read_t15r in threplay. */
export function parseTh15(original: Uint8Array): DecodedReplay {
  const decodedata = decodeModernBody(
    original,
    { blockSize: 0x400, base: 0x5c, add: 0xe1 },
    { blockSize: 0x100, base: 0x7d, add: 0x3a },
  );

  const splits: ReplayStageSplit[] = [];
  let stageOffset = 0xa4;
  let frameCount = 0;
  const stageCount = Math.min(decodedata[0x88] ?? 0, 6);
  for (let i = 0; i < stageCount; i++) {
    const split = emptySplit();
    split.stage = decodedata[stageOffset] ?? null;
    split.score = readBufferedUint32LE(decodedata, stageOffset + 0x30) * 10;
    split.power = (readBufferedUint32LE(decodedata, stageOffset + 0x64) / 100).toFixed(2);
    split.piv = Math.trunc(readBufferedUint32LE(decodedata, stageOffset + 0x58) / 1000) * 10;
    const lives = decodedata[stageOffset + 0x74] ?? 0;
    const livePieces = decodedata[stageOffset + 0x78] ?? 0;
    const bombs = decodedata[stageOffset + 0x80] ?? 0;
    const bombPieces = decodedata[stageOffset + 0x84] ?? 0;
    split.lives = resourceCount(lives, livePieces, 3);
    split.graze = readBufferedUint32LE(decodedata, stageOffset + 0x40);
    split.bombs = resourceCount(bombs, bombPieces, 8);
    const stageFrameCount = readBufferedUint32LE(decodedata, stageOffset + 0x4);
    split.frameCount = stageFrameCount;
    splits.push(split);
    frameCount += stageFrameCount;
    stageOffset += readBufferedUint32LE(decodedata, stageOffset + 0x8) + 0x238;
  }

  const userdata = readModernUserdata(new ByteReader(original));
  toStageEndScores(splits, userdata.score);
  const character = normalizeText(userdata.character);
  const { ja: characterNameJa, en: characterNameEn } = localizeCharacterName("th15", character);

  return {
    game: "th15",
    gameTitle: REPLAY_GAME_TITLES.th15,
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
  };
}
