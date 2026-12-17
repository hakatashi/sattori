#!/usr/bin/env python3
"""ゲームのexeが再ビルドされたとき、MODが使うグローバル変数のRVAを新exeへ追随させる。

旧exeでその変数をRIP相対で参照している命令を列挙し、前後W命令のニーモニック列
(即値のアドレス・RIPオフセットは正規化して比べる)が完全に一致する命令を新exeから探して、
その参照先アドレスを集計する。参照箇所の大半が同じ新アドレスに対応すれば、それが移動先。
コードがほぼそのままでデータ配置だけがずれた更新(Steam版th06cの2026-12-17更新など)に効く。
実機でスコア一致を確かめるまでは推定にすぎない(`verify-game-update` skill §3)。

構造体の途中のフィールドのように直接参照されない変数は、同じ構造体の直接参照される
フィールド(先頭など)を対応付け、オフセットを足して求める。

使い方:
    objdump -d --no-show-raw-insn -M intel old/th06c.exe > old.dis
    objdump -d --no-show-raw-insn -M intel new/th06c.exe > new.dis
    python3 scripts/map-rva-across-builds.py old.dis new.dis 0x3A3B4C [--image-base 0x140000000] [--window 6]
"""
import argparse
import re
from collections import Counter, defaultdict

LINE_RE = re.compile(r"\s+([0-9a-f]+):\t(.*)$")
TARGET_RE = re.compile(r"# 0x([0-9a-f]+)")


def load(path):
    out = []
    with open(path) as f:
        for line in f:
            m = LINE_RE.match(line)
            if not m:
                continue
            ins = m.group(2)
            t = TARGET_RE.search(ins)
            norm = re.sub(r"\s+#.*", "", ins)
            norm = re.sub(r"rip\+0x[0-9a-f]+", "rip+X", norm)
            norm = re.sub(r"0x[0-9a-f]{8,}", "ADDR", norm)
            out.append((int(m.group(1), 16), norm, int(t.group(1), 16) if t else None))
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("old_dis")
    p.add_argument("new_dis")
    p.add_argument("rva", type=lambda s: int(s, 16))
    p.add_argument("--image-base", type=lambda s: int(s, 16), default=0x140000000)
    p.add_argument("--window", type=int, default=6, help="前後に比べる命令数")
    args = p.parse_args()

    old, new, w = load(args.old_dis), load(args.new_dis), args.window
    target = args.image_base + args.rva
    index = defaultdict(list)
    for i in range(len(new) - 2 * w):
        index[tuple(n for _, n, _ in new[i:i + 2 * w + 1])].append(i + w)

    votes = Counter()
    refs = 0
    for i, (addr, norm, tgt) in enumerate(old):
        if tgt != target or i < w:
            continue
        refs += 1
        hits = index.get(tuple(n for _, n, _ in old[i - w:i + w + 1]), [])
        mapped = [new[j][2] for j in hits if new[j][2] is not None]
        print(f"{addr:#x} {norm:<40} -> {[hex(m - args.image_base) for m in mapped]}")
        votes.update(set(mapped))
    print(f"旧exeの参照箇所: {refs}")
    for addr, n in votes.most_common():
        print(f"候補 RVA {addr - args.image_base:#010x}: {n}/{refs}箇所が一致")


if __name__ == "__main__":
    main()
