#!/usr/bin/env python3
"""th18(東方虹龍洞 ver1.00a)のスコアのカンスト解除版の実行ファイルを、無印の`th18.exe`から作る。

    python3 scripts/build-th18-score-uncap.py worker/games/th18/th18.exe worker/games/th18/th18_score_uncap.exe

パッチの内容は「Unconnected Marketeers - Counterstop Removal Patch by 32th System」の定義
(thcrap形式、下のURLのコミットca64b08d)をそのまま写したもの。thcrapは起動時にメモリ上へ当てるが、
録画では実行ファイルへ静的に当てる。適用済みの実行ファイルは配布されていない。

- https://github.com/32th-System/crap/blob/master/score_uncap/th18.v1.00a.js
- https://github.com/32th-System/crap/blob/master/score_uncap/global.js (new_cap・new_cap+1の値)

経緯と検証は worker/docs/titles/th18.md。
"""
import hashlib
import struct
import sys

VANILLA_SHA256 = "5aeb74b19939a29a8cf06e4fe7777aaf9139e93478507e039f43318171020e9f"
PATCHED_SHA256 = "1225d5c35ad17d8c7dea96fa0b07e6ab251972efd8aa041cf2945d0a6fefc625"

# RVA。内部値(表示値の1/10)の上限999,999,999(とその+1)の即値を、2^31-2(とその+1)へ書き換える。
NEW_CAP = (
    0x2a665, 0x2a7fd, 0x30eab, 0x4476b, 0x44ad9, 0x44c00, 0x462eb, 0x463b1, 0x4656e, 0x46ac6, 0x46d09, 0x5f2c4,
)
NEW_CAP_PLUS_1 = (
    0x19e70, 0x2a659, 0x2a80f, 0x30eb6, 0x4477a, 0x44ade, 0x44c05, 0x46302, 0x463a1, 0x46578, 0x46ad7, 0x46d1a,
    0x5f2cf, 0x97937, 0x98515, 0xa4248, 0xaee78,
)
# 面の切り替えで、リプレイに記録された(無印の上限で頭打ちの)開始時スコアへ戻さないための修正。
# 状態構造体の代入関数(0x17a60)の呼び出し2か所を、スコア(+0x20)だけ元の値を保つ関数へ向ける。
STAGE_TRANSITION_CALLS = (0x179c2, 0x63040)
ASSIGN_FUNCTION = 0x17a60
# 上の関数の置き場所。thcrapは別に確保したメモリへ置くが、ここでは.textの末尾の余白(ゼロ埋め)を使う。
CODECAVE = 0xac7d0


def rel32(source, target):
    """source(5バイトのcall命令の先頭)からtargetへの相対値。"""
    return struct.pack("<i", target - (source + 5))


def read_sections(data):
    """[(名前, セクションヘッダの位置, VirtualSize, RVA, SizeOfRawData, PointerToRawData)]"""
    pe = struct.unpack_from("<I", data, 0x3c)[0]
    count, = struct.unpack_from("<H", data, pe + 6)
    optional_size, = struct.unpack_from("<H", data, pe + 20)
    sections = []
    for i in range(count):
        header = pe + 24 + optional_size + 40 * i
        name = bytes(data[header:header + 8]).rstrip(b"\0").decode()
        sections.append((name, header, *struct.unpack_from("<IIII", data, header + 8)))
    return sections


def build(vanilla):
    if hashlib.sha256(vanilla).hexdigest() != VANILLA_SHA256:
        raise SystemExit("入力が ver1.00a の無印の th18.exe ではありません(SHA-256が違います)")
    data = bytearray(vanilla)
    sections = read_sections(data)

    def replace(rva, old, new):
        for _, _, _, start, raw_size, raw_offset in sections:
            if start <= rva < start + raw_size:
                offset = raw_offset + rva - start
                break
        else:
            raise SystemExit(f"RVA {rva:#x} がどのセクションにもありません")
        if data[offset:offset + len(old)] != old:
            raise SystemExit(f"RVA {rva:#x} の元の値が想定と違います")
        data[offset:offset + len(new)] = new

    for rva in NEW_CAP:
        replace(rva, struct.pack("<I", 999_999_999), struct.pack("<I", 0x7ffffffe))
    for rva in NEW_CAP_PLUS_1:
        replace(rva, struct.pack("<I", 1_000_000_000), struct.pack("<I", 0x7fffffff))

    call_in_cave = CODECAVE + 8
    cave = (
        bytes.fromhex("56 8b7120 ff742408")  # push esi / mov esi,[ecx+0x20] / push [esp+8]
        + b"\xe8" + rel32(call_in_cave, ASSIGN_FUNCTION)
        + bytes.fromhex("897120 5e c20400")  # mov [ecx+0x20],esi / pop esi / ret 4
    )
    replace(CODECAVE, bytes(len(cave)), cave)
    for rva in STAGE_TRANSITION_CALLS:
        replace(rva, b"\xe8" + rel32(rva, ASSIGN_FUNCTION), b"\xe8" + rel32(rva, CODECAVE))

    # 余白に置いた関数までを.textの範囲に含める。
    _, header, _, start, _, _ = next(s for s in sections if s[0] == ".text")
    struct.pack_into("<I", data, header + 8, CODECAVE + len(cave) - start)
    return bytes(data)


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    with open(sys.argv[1], "rb") as f:
        patched = build(f.read())
    digest = hashlib.sha256(patched).hexdigest()
    if digest != PATCHED_SHA256:
        raise SystemExit(f"出力のSHA-256が検証済みのものと違います: {digest}")
    with open(sys.argv[2], "wb") as f:
        f.write(patched)
    print(f"{sys.argv[2]}: {digest}")


if __name__ == "__main__":
    main()
