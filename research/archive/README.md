# research/archive — 採用しなかった検証コード

技術検証（[`docs/runbooks/experiment-workflow.md`](../../docs/runbooks/experiment-workflow.md)）で**採用しなかった**
コードの置き場所。`research/touhou-recorder/`（旧 PoC のスナップショット）とは別で、こちらは sattori 上での
検証から生まれたもの。

## 規則

- 1テーマ1ディレクトリ: `research/archive/<テーマ>/`。中に `README.md`（何を試したか・なぜ採用しなかったか・
  元にした検証レポートへのリンク・動かすための前提）を置く。
- **検証レポート（`docs/reports/`）からここへパスでリンクを張る**。commit hash では参照しない
  （公開ミラーは `git filter-repo` を通すので hash が変わる）。
- ここに置いたコードはビルド・テスト・Dependabot の対象外にする（ワークスペースに入れない）。
- 公開してよいものだけを置く。アカウントID・リソースID・jobId 等は伏せる（`scripts/check-public-mirror.sh`）。

## 一覧

- [`mod-probes/`](mod-probes/README.md) — MOD のステージ・スコア探索用プローブ（Issue #392）
- [`desync-false-positive-probes/`](desync-false-positive-probes/README.md) — リプレイずれ誤検知の調査用のメモリ観測・th20 のコード書き換え（2026-11-24）
- [`spell-practice-list-template-probes/`](spell-practice-list-template-probes/README.md) — スペルプラクティス耐久リプレイがリプレイ一覧へ戻る件の終了検知の検証（2026-11-24）
- [`th10-resave-frame-count/`](th10-resave-frame-count/README.md) — th10 の複数回保存リプレイのフレーム数を実値へ直すスクリプト。方法は有効だったが、本番コードではない（2026-12-24）
