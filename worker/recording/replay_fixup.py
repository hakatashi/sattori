"""録画前のリプレイの補正。th10の複数回保存されたリプレイのフレーム数を実値へ直す(Issue #487)。

th10は同じプレイを保存し直すたびに、面ごとのフレーム数を0へ戻さずに足し込む(2回目で2倍、
3回目で3倍)。再生時は入力データの終わりを越えて、続くfpsの記録を入力として読むので、面の
切り替わりで記録に無いボムが発動してずれる。入力データ自体は壊れていないので、フレーム数の
欄だけを書き換え、圧縮と暗号化をやり直したファイルを作る。

**確信が持てないリプレイは一切変えない**: 正常なもの、倍率が整数にならないもの、面によって
倍率が違うもの、想定どおりに読めないものは、元のバイト列をそのまま使う。判定は
`packages/replay-parser/src/games/th10.ts` の `th10SaveCount()` と揃えてある
(`docs/decisions/0096-th10-resave-frame-count-rewrite-file.md`)。
"""
import struct
from collections import deque

_HEADER_SIZE = 36
_USERDATA_OFFSET_FIELD = 12
_COMPRESSED_SIZE_FIELD = 28
_BODY_SIZE_FIELD = 32

# XORの難読化の (ブロック長, 鍵の初期値, 1バイトごとの鍵の増分)。復号はこの順に、暗号化は逆順に当てる。
_XOR_PASSES = ((0x400, 0xAA, 0xE1), (0x80, 0x3D, 0x7A))

_STAGE_COUNT_OFFSET = 0x4C
_FIRST_STAGE_OFFSET = 0x64
_STAGE_HEADER_SIZE = 0x1C4
_MAX_STAGES = 6

_WINDOW_SIZE = 0x2000
_MIN_MATCH = 3
_MAX_MATCH = 18
# 一致を探す範囲。書き込み中の位置に近い辞書の端を避けるため、窓より少し狭くする。
_MAX_DISTANCE = _WINDOW_SIZE - 0x20
_MAX_MATCH_CANDIDATES = 8

# ヘッダのサイズは利用者が与える値なので、確保する前に上限で弾く(実物は1MB未満)。
_MAX_BODY_SIZE = 16 * 1024 * 1024


class ReplayFormatError(ValueError):
    """th10のリプレイとして想定どおりに読めない。"""


def fix_th10_resaved_frame_counts(data, log=print):
    """複数回保存されたth10のリプレイなら、フレーム数を直したバイト列を返す。

    それ以外は `data` をそのまま返す。補正できないことを理由に録画を止めない
    (元のリプレイで録画し、ずれは従来どおり事後の検証で警告する)。
    """
    try:
        fixed, save_count = _fix(data)
    except (ReplayFormatError, struct.error, IndexError) as e:
        log(f"WARNING: リプレイのフレーム数を確認できませんでした。元のまま録画します: {e!r}")
        return data
    if save_count is None:
        log("リプレイのフレーム数がデータ長と整合しません。元のまま録画します")
    elif save_count > 1:
        log(f"{save_count}回保存されたリプレイのため、面ごとのフレーム数を実値(1/{save_count})へ直しました")
    return fixed


def _fix(data):
    body = decode_body(data)
    stages = _read_stages(body)
    save_count = _save_count(stages)
    if save_count is None or save_count == 1:
        return data, save_count
    for offset, frame_count, _ in stages:
        struct.pack_into("<I", body, offset + 4, frame_count // save_count)
    fixed = _replace_body(data, body)
    if decode_body(fixed) != body:
        raise ReplayFormatError("作り直したリプレイを復号しても元の本文に戻りません")
    return fixed, save_count


def _read_stages(body):
    """面ごとの (オフセット, フレーム数, データ長) を返す。"""
    count = body[_STAGE_COUNT_OFFSET]
    if not 1 <= count <= _MAX_STAGES:
        raise ReplayFormatError(f"面の数が不正です: {count}")
    stages = []
    offset = _FIRST_STAGE_OFFSET
    for _ in range(count):
        frame_count, data_size = struct.unpack_from("<II", body, offset + 4)
        stages.append((offset, frame_count, data_size))
        offset += _STAGE_HEADER_SIZE + data_size
    if offset != len(body):
        raise ReplayFormatError(f"面データの終わり({offset})が本文の長さ({len(body)})と一致しません")
    return stages


def _save_count(stages):
    """全面に共通する倍率(1なら正常)。整数にならない・面によって違うならNone。"""
    counts = set()
    for _, frame_count, data_size in stages:
        # 1フレームにつき入力6バイト、30フレームごとにfpsの記録1バイト。
        real = round(data_size / (6 + 1 / 30))
        if real == 0 or frame_count == 0 or frame_count % real != 0:
            return None
        counts.add(frame_count // real)
    return counts.pop() if len(counts) == 1 else None


def decode_body(data):
    """リプレイの本文を復号・展開する。"""
    if len(data) < _HEADER_SIZE:
        raise ReplayFormatError("ファイルがヘッダより短いです")
    compressed_size, = struct.unpack_from("<I", data, _COMPRESSED_SIZE_FIELD)
    body_size, = struct.unpack_from("<I", data, _BODY_SIZE_FIELD)
    if compressed_size > len(data) - _HEADER_SIZE or body_size > _MAX_BODY_SIZE:
        raise ReplayFormatError(f"本文のサイズが不正です: {compressed_size} / {body_size}")
    buffer = bytearray(data[_HEADER_SIZE:_HEADER_SIZE + compressed_size])
    for xor_pass in _XOR_PASSES:
        buffer = _deobfuscate(buffer, *xor_pass)
    return _decompress(buffer, body_size)


def _replace_body(data, body):
    """本文だけを差し替えたリプレイを作る。後続のUSERセクションはそのまま移す。"""
    old_size, = struct.unpack_from("<I", data, _COMPRESSED_SIZE_FIELD)
    userdata_offset, = struct.unpack_from("<I", data, _USERDATA_OFFSET_FIELD)
    old_end = _HEADER_SIZE + old_size
    if not old_end <= userdata_offset <= len(data):
        raise ReplayFormatError(f"USERセクションの位置が不正です: {userdata_offset}")

    buffer = _compress(body)
    for xor_pass in reversed(_XOR_PASSES):
        buffer = _obfuscate(buffer, *xor_pass)

    header = bytearray(data[:_HEADER_SIZE])
    struct.pack_into("<I", header, _COMPRESSED_SIZE_FIELD, len(buffer))
    struct.pack_into("<I", header, _USERDATA_OFFSET_FIELD, userdata_offset - old_size + len(buffer))
    return bytes(header + buffer + data[old_end:])


def _obfuscated_length(length, block_size):
    """先頭から何バイトが難読化されているか。末尾の端数は平文のまま残る。"""
    odd = length & 1
    if length % block_size < block_size // 4:
        length -= length % block_size
    return max(0, length - odd)


def _xor_keystream(data, key, increment):
    # 鍵は1バイトごとにincrementずつ増える。256バイトで1周する。
    period = bytes((key + increment * i) & 0xFF for i in range(256))
    stream = (period * (len(data) // 256 + 1))[:len(data)]
    return (int.from_bytes(data, "big") ^ int.from_bytes(stream, "big")).to_bytes(len(data), "big")


def _deobfuscate(buffer, block_size, key, increment):
    end = _obfuscated_length(len(buffer), block_size)
    mixed = _xor_keystream(buffer[:end], key, increment)
    out = bytearray()
    for start in range(0, end, block_size):
        # ブロックは末尾から1バイトおきに並べ、続けて残りの半分を同じように並べてある。
        block = mixed[start:start + block_size]
        half = (len(block) + 1) // 2
        backwards = bytearray(len(block))
        backwards[0::2] = block[:half]
        backwards[1::2] = block[half:]
        out += backwards[::-1]
    return out + buffer[end:]


def _obfuscate(buffer, block_size, key, increment):
    end = _obfuscated_length(len(buffer), block_size)
    mixed = bytearray()
    for start in range(0, end, block_size):
        backwards = buffer[start:min(start + block_size, end)][::-1]
        mixed += backwards[0::2] + backwards[1::2]
    return bytearray(_xor_keystream(mixed, key, increment)) + buffer[end:]


def _decompress(buffer, body_size):
    """LZSSを展開する。

    符号は「1 + 8ビットの値」か「0 + 13ビットの辞書の位置(1始まり) + 4ビットの長さ-3」。
    辞書の位置0は終端を表す。
    """
    bits = "".join(f"{byte:08b}" for byte in buffer)
    # 辞書は最初0で埋まっているので、その分を先頭に置いて過去の出力として参照する。
    out = bytearray(_WINDOW_SIZE)
    goal = _WINDOW_SIZE + body_size
    pos = 0
    while len(out) < goal:
        is_literal = bits[pos:pos + 1] == "1"
        end = pos + (9 if is_literal else 18)
        if end > len(bits):
            raise ReplayFormatError("圧縮データが途中で終わっています")
        if is_literal:
            out.append(int(bits[pos + 1:end], 2))
        else:
            index = int(bits[pos + 1:pos + 14], 2)
            if index == 0:
                raise ReplayFormatError("圧縮データの終端が本文の長さより手前にあります")
            length = int(bits[pos + 14:end], 2) + _MIN_MATCH
            distance = (len(out) - (index - 1)) % _WINDOW_SIZE or _WINDOW_SIZE
            start = len(out) - distance
            chunk = out[start:start + length]
            # 一致が書き込み中の位置へ重なるときは、同じ並びの繰り返しになる。
            out += (chunk * (length // len(chunk) + 1))[:length]
        pos = end
    if len(out) != goal:
        raise ReplayFormatError("展開した本文が記録された長さを超えています")
    return out[_WINDOW_SIZE:]


def _compress(body):
    """`_decompress()` で元に戻るLZSSの圧縮データを作る。"""
    codes = []
    candidates = {}  # 3バイトの並び -> それが現れた位置(古い順)
    pos = 0
    while pos < len(body):
        length, match = _longest_match(body, pos, candidates.get(bytes(body[pos:pos + _MIN_MATCH]), ()))
        if length:
            codes.append(f"0{match % _WINDOW_SIZE + 1:013b}{length - _MIN_MATCH:04b}")
        else:
            length = 1
            codes.append(f"1{body[pos]:08b}")
        for i in range(pos, pos + length):
            candidates.setdefault(
                bytes(body[i:i + _MIN_MATCH]), deque(maxlen=_MAX_MATCH_CANDIDATES)).append(i)
        pos += length
    codes.append("0" * 18)  # 終端
    bits = "".join(codes)
    bits += "0" * (-len(bits) % 8)
    return bytearray(int(bits, 2).to_bytes(len(bits) // 8, "big"))


def _longest_match(body, pos, candidates):
    """`pos` からの並びと一致する最長の (長さ, 位置)。無ければ (0, 0)。"""
    limit = min(_MAX_MATCH, len(body) - pos)
    if limit < _MIN_MATCH:
        return 0, 0
    best = (0, 0)
    for match in reversed(candidates):
        if pos - match > _MAX_DISTANCE:
            break
        if match % _WINDOW_SIZE == _WINDOW_SIZE - 1:
            continue  # 1始まりの13ビットでは0になり、終端と区別できない
        if best[0] and body[match + best[0]] != body[pos + best[0]]:
            continue  # これまでの最長を超えられない
        length = _MIN_MATCH
        while length < limit and body[match + length] == body[pos + length]:
            length += 1
        if length > best[0]:
            best = (length, match)
            if length == limit:
                break
    return best
