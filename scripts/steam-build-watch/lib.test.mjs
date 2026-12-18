// node --test scripts/steam-build-watch/lib.test.mjs
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractPublicBranch, extractVersions, updateIssueBody, updateIssueTitle } from "./lib.mjs";

const TITLE = { game: "th06nc", name: "東方紅魔郷: New Classic", appId: 4659620, buildid: "27438036" };

describe("extractPublicBranch", () => {
  it("公開ブランチの buildid と更新時刻を取り出す", () => {
    const response = {
      status: "success",
      data: { 4659620: { depots: { branches: { public: { buildid: "27438036", timeupdated: "1797505886" } } } } },
    };
    assert.deepEqual(extractPublicBranch(response, 4659620), { buildid: "27438036", timeupdated: 1797505886 });
  });

  it("失敗応答や形の違う応答は例外にする(黙って見逃さない)", () => {
    assert.throws(() => extractPublicBranch({ status: "failed" }, 4659620));
    assert.throws(() => extractPublicBranch({ status: "success", data: {} }, 4659620));
    assert.throws(() =>
      extractPublicBranch({ status: "success", data: { 4659620: { depots: { branches: { public: { buildid: 1 } } } } } }, 4659620),
    );
  });
});

describe("extractVersions", () => {
  it("v1.0.8 や ver1.00a を抜き出す", () => {
    assert.deepEqual(extractVersions('We have released an update (v1.0.8) for "New Classic". v1.0.8'), ["v1.0.8"]);
    assert.deepEqual(extractVersions("ver1.00a を公開"), ["ver1.00a"]);
    assert.deepEqual(extractVersions("Fixed minor bugs."), []);
  });
});

describe("updateIssueTitle / updateIssueBody", () => {
  it("タイトルに buildid を含める(重複判定に使う)", () => {
    assert.equal(updateIssueTitle(TITLE, "27500000"), "Steam更新検知: th06nc (東方紅魔郷: New Classic) buildid 27500000");
  });

  it("本文に新旧の buildid・お知らせ・手順への誘導を含める", () => {
    const body = updateIssueBody({
      title: TITLE,
      branch: { buildid: "27500000", timeupdated: 1797505886 },
      news: [
        {
          appid: 4659620,
          date: 1796863200,
          title: "Update Notice",
          url: "https://example.com/n",
          contents: "We have released an update (v1.0.9).[b]bold[/b]",
          tags: ["patchnotes"],
        },
      ],
      repoWatchPath: "scripts/steam-build-watch/known-builds.json",
    });
    assert.match(body, /\| 確認済みの buildid \| 27438036 \|/);
    assert.match(body, /\| 現在の buildid \| 27500000 \|/);
    assert.match(body, /`v1\.0\.9`/);
    assert.match(body, /> We have released an update \(v1\.0\.9\)\. bold/);
    assert.match(body, /verify-game-update/);
  });
});
