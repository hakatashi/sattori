#!/usr/bin/env node
// Steam の公開ブランチの buildid を確認済みの値(known-builds.json)と比べ、変わっていれば
// hakatashi/sattori-dev に Issue を作る(Issue #469)。.github/workflows/steam-build-watch.yml
// から定期実行する。
//
//   DRY_RUN=1 node scripts/steam-build-watch/check.mjs   # Issue を作らず、作る内容を出力する
//
// 環境変数: GH_REPO(既定 hakatashi/sattori-dev)、GH_TOKEN(gh CLI が使う)、RUN_URL(取得失敗時の
// Issue に載せる実行 URL)。buildid を1つでも取得できなければ、Issue を作った上で終了コード1で終わる
// (Actions の実行が失敗扱いになり、通知も飛ぶ)。

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FETCH_FAILURE_ISSUE_TITLE,
  extractPublicBranch,
  fetchFailureIssueBody,
  updateIssueBody,
  updateIssueTitle,
} from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_WATCH_PATH = "scripts/steam-build-watch/known-builds.json";
const REPO = process.env.GH_REPO || "hakatashi/sattori-dev";
const DRY_RUN = process.env.DRY_RUN === "1";
const NEWS_COUNT = 3;

async function fetchJson(url, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < attempts) await new Promise((r) => setTimeout(r, 5_000 * attempt));
    }
  }
  throw new Error(`${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function fetchNews(appIds) {
  const items = [];
  for (const appId of appIds) {
    try {
      const res = await fetchJson(
        `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=${NEWS_COUNT}&maxlength=600`,
      );
      items.push(...(res.appnews?.newsitems ?? []));
    } catch (err) {
      // お知らせは判断材料にすぎないので、取れなくても Issue は作る。
      console.warn(`news for ${appId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return items.sort((a, b) => b.date - a.date).slice(0, NEWS_COUNT);
}

function gh(args) {
  return execFileSync("gh", ["--repo", REPO, ...args], { encoding: "utf8" });
}

/** 同じタイトルの Issue が(状態を問わず)既にあるか。`openOnly` なら開いているものだけ。 */
function issueExists(title, openOnly = false) {
  const found = JSON.parse(
    gh([
      "issue", "list", "--state", openOnly ? "open" : "all", "--limit", "20",
      "--search", `"${title}" in:title`, "--json", "title",
    ]),
  );
  return found.some((issue) => issue.title === title);
}

function createIssue(title, body) {
  if (DRY_RUN) {
    console.log(`--- [dry run] would create issue: ${title}\n${body}\n---`);
    return;
  }
  if (issueExists(title, title === FETCH_FAILURE_ISSUE_TITLE)) {
    console.log(`issue already exists: ${title}`);
    return;
  }
  console.log(gh(["issue", "create", "--title", title, "--body", body]).trim());
}

const { titles } = JSON.parse(readFileSync(path.join(here, "known-builds.json"), "utf8"));
const failures = [];

for (const title of titles) {
  let branch;
  try {
    branch = extractPublicBranch(await fetchJson(`https://api.steamcmd.net/v1/info/${title.appId}`), title.appId);
  } catch (err) {
    failures.push({ title, error: err instanceof Error ? err.message : String(err) });
    continue;
  }
  if (branch.buildid === title.buildid) {
    console.log(`${title.game}: buildid ${branch.buildid} (unchanged)`);
    continue;
  }
  console.log(`${title.game}: buildid ${title.buildid} -> ${branch.buildid}`);
  const news = await fetchNews(title.newsAppIds ?? [title.appId]);
  createIssue(updateIssueTitle(title, branch.buildid), updateIssueBody({ title, branch, news, repoWatchPath: REPO_WATCH_PATH }));
}

if (failures.length > 0) {
  for (const { title, error } of failures) console.error(`${title.game}: ${error}`);
  createIssue(FETCH_FAILURE_ISSUE_TITLE, fetchFailureIssueBody(failures, process.env.RUN_URL ?? "(local run)"));
  process.exit(1);
}
