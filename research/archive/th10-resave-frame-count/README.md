# th10 の複数回保存リプレイのフレーム数を直すスクリプト（検証用）

[`docs/research/2026-12-24-replay-desync-survey.md`](../../../docs/research/2026-12-24-replay-desync-survey.md) §3.6 の
検証で使った。本番のコードではない。面ごとのフレーム数だけを実値へ戻し、圧縮・暗号化をやり直して書き出す。

```bash
pnpm --filter @sattori/touhou-replay-parser build
node fix10.mjs <元のリプレイ.rpy> <出力.rpy>
```

書き出した後に自分で復号し、意図した本文と一致しなければ例外で止まる。フレーム数が実値の整数倍でない場合も止まる。
