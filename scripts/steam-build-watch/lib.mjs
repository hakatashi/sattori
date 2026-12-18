// Steam の buildid 監視(Issue #469)の、ネットワークに触れない部分。check.mjs から使い、
// lib.test.mjs(`node --test`)で検証する。

/** api.steamcmd.net の `/v1/info/{appId}` の応答から公開ブランチの buildid 等を取り出す。 */
export function extractPublicBranch(response, appId) {
  if (response?.status !== "success") {
    throw new Error(`api.steamcmd.net returned status ${JSON.stringify(response?.status)}`);
  }
  const branch = response.data?.[String(appId)]?.depots?.branches?.public;
  if (typeof branch?.buildid !== "string" || !/^\d+$/.test(branch.buildid)) {
    throw new Error(`no public branch buildid for app ${appId}`);
  }
  const timeupdated = Number(branch.timeupdated);
  return { buildid: branch.buildid, timeupdated: Number.isFinite(timeupdated) ? timeupdated : null };
}

/** 検知用 Issue のタイトル。同じ buildid の Issue を二度作らないための重複判定にも使う。 */
export function updateIssueTitle(title, buildid) {
  return `Steam更新検知: ${title.game} (${title.name}) buildid ${buildid}`;
}

export const FETCH_FAILURE_ISSUE_TITLE = "Steam buildid 監視: buildid を取得できない";

/** お知らせ本文から `v1.0.8` のような版番号を重複なく抜き出す。 */
export function extractVersions(text) {
  return [...new Set(text.match(/\bv(?:er\.?\s*)?\d+\.\d+(?:\.\d+)?[a-z]?\b/gi) ?? [])];
}

function formatUnixTime(seconds) {
  return seconds === null ? "不明" : `${new Date(seconds * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

/** Steam のお知らせ本文は BBCode と改行混じりなので、Issue に貼れるよう1段落に潰す。 */
function flattenNewsContents(contents) {
  return contents
    .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 検知用 Issue の本文。 */
export function updateIssueBody({ title, branch, news, repoWatchPath }) {
  const lines = [
    `Steam の公開ブランチの buildid が、確認済みの値から変わりました(\`${repoWatchPath}\`)。`,
    "ゲームの公式アップデートが配信された可能性があります。",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    `| タイトル | ${title.game}(${title.name}) |`,
    `| ストア App ID | [${title.appId}](https://store.steampowered.com/app/${title.appId}/) |`,
    `| 確認済みの buildid | ${title.buildid} |`,
    `| 現在の buildid | ${branch.buildid} |`,
    `| 公開ブランチの最終更新 | ${formatUnixTime(branch.timeupdated)} |`,
    `| 履歴 | [SteamDB](https://steamdb.info/app/${title.appId}/patchnotes/) |`,
    "",
    "## 直近のお知らせ",
    "",
    "判定には使っていない(版番号の記載が無い・セール告知と兼用・他タイトルのお知らせで告知される、",
    "などがあるため)。人が判断する材料として添付する。",
    "",
  ];
  if (news.length === 0) {
    lines.push("(取得できたお知らせはありません)", "");
  }
  for (const item of news) {
    const text = flattenNewsContents(item.contents ?? "");
    const versions = extractVersions(`${item.title} ${text}`);
    lines.push(
      `### ${new Date(item.date * 1000).toISOString().slice(0, 10)} [${item.title}](${item.url})`,
      "",
      `- App ID ${item.appid}${item.tags?.includes("patchnotes") ? "、`patchnotes` タグあり" : ""}`,
      ...(versions.length > 0 ? [`- 本文中の版番号: ${versions.map((v) => `\`${v}\``).join(" ")}`] : []),
      "",
      `> ${text}`,
      "",
    );
  }
  lines.push(
    "## 次にやること",
    "",
    "1. `.claude/skills/verify-game-update/SKILL.md` の手順でゲームデータを差し替え、録画とリプレイの互換性を検証する。",
    "   Sattori が使っているのが Steam 版でないタイトル(th20 など)は、Steam の更新が公式パッチ配信の目安になるだけなので、",
    "   公式サイトで同じ版のパッチが出ているかを先に確認する。",
    `2. 対応する PR で \`${repoWatchPath}\` の \`${title.game}\` の \`buildid\` を \`${branch.buildid}\` に更新する。`,
    "   ゲーム側の変更が録画に影響しなかった場合も、確認済みとして更新してこの Issue を閉じる。",
    "",
    "_この Issue は `.github/workflows/steam-build-watch.yml` が自動で作成しました(Issue #469)。_",
  );
  return lines.join("\n");
}

/** 取得失敗時の Issue 本文。 */
export function fetchFailureIssueBody(failures, runUrl) {
  return [
    "Steam の buildid を取得できませんでした。このままだとゲームの更新に気づけません。",
    "",
    ...failures.map(({ title, error }) => `- ${title.game}(App ID ${title.appId}): ${error}`),
    "",
    `実行: ${runUrl}`,
    "",
    "取得元の api.steamcmd.net は第三者のサービスで、仕様変更や停止がありうる(`docs/decisions/0092-game-update-detection.md`)。",
    "一時的な障害なら次回以降の実行で直るので、直ったことを確認してこの Issue を閉じる。",
    "続くようなら取得方法の切り替えを検討する。",
    "",
    "_この Issue は `.github/workflows/steam-build-watch.yml` が自動で作成しました(Issue #469)。_",
  ].join("\n");
}
