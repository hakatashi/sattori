"""MOD(`mods/`)が書き出すログの読み取り。

シーケンス完了等のマーカー待ち・ScoreMonitor によるリプレイずれ(デシンク)の
事後検証(Issue #103)を担う。

**fps暴走検知(旧`scan_fps_runaway()`)は削除済み**([`decisions/0043`](../../docs/decisions/0043-remove-fps-runaway-detection.md))。
MOD側の`fps_monitor.cpp`(`FpsMonitor: ...`行を出力していたスレッド)も、誰も読まない
ログだったためIssue #392で削除した。
"""
import datetime
import os
import re
import time


# ---------------------------------------------------------------------------
# リプレイずれ(デシンク)の事後検証(Issue #103)
# ---------------------------------------------------------------------------
# mods/monitor/score_monitor.* が1秒間隔でMODログへ出力する
# "ScoreMonitor: score=N stage=N lives=N graze=N epoch_ms=N" 行から、リプレイ
# 再生終了時点のゲーム内スコア(生値)を読み取る。th06/07/08/11/20は実機検証済み
# (touhou-recorder reports/53_phase53_score_monitor_all_titles.md)。th10は別途
# reports/57で実機検証済み(mods/th10_replay_autoplay/dllmain.cpp参照)。th128は
# reports/71で実機検証済み(mods/th128_replay_autoplay/dllmain.cpp参照)。
SCORE_MONITOR_RE = re.compile(
    r"ScoreMonitor: score=(\d+) stage=(-?\d+) lives=(-?\d+) graze=(-?\d+) epoch_ms=(\d+)"
)

# MOD内部のスコア生値を画面表示値(=リプレイファイルの記録スコアと同じ単位)へ
# 換算する倍率。タイトルごとに実機で確認済みの値
# (reports/53_phase53_score_monitor_all_titles.md)。th06・th06c・th06ncは等倍
# (th06c/th06ncはオリジナルth06の完全な再実装だが、スコアの倍率はth06から
# 変わっていない、touhou-recorder reports/75・79)で、他はTH10以降のエンジンの
# 慣習(内部値が表示値の1/10)を引き継いでいる。
GAME_SCORE_MULTIPLIERS = {
    "th06": 1,
    "th06c": 1,
    "th06nc": 1,
    "th07": 10,
    "th08": 10,
    "th10": 10,
    "th11": 10,
    "th12": 10,
    "th13": 10,
    "th14": 10,
    "th15": 10,
    "th16": 10,
    "th20": 10,
    "th128": 10,
}

# th07/th08(ポインタ間接参照方式)は、状態構造体が未初期化/解放済みの一瞬だけ
# 別用途のメモリを読んでしまい、グレイズが現実離れした値(例: -1878654718)になる
# 「ゴミ値」サンプルが1回だけ記録されることがある(reports/53参照)。グレイズは
# どのタイトル・どの局面でも現実的な上限を大きく超えることがないため、この範囲を
# 外れたサンプルは機械的に除外する。
GRAZE_GARBAGE_MAX = 1_000_000

# 最終値が記録スコアをわずかに下回るだけなら、ずれ無しとみなす許容(記録スコアに対する割合)。
# th07/th11/th13は最終ステージだけ、ゲーム側の記録・再生の差で再生の最終値が決定的に
# 記録より少し低くなる(偽陽性7本は-0.0000〜-0.22%、真陽性で最も差が小さいのは-20.8%。
# docs/reports/2026-11-24-desync-false-positive-investigation.md §4.3・§5 P3)。
# **下回る側にしか許容を設けない**: 上回る側には真陽性(th20 cf96dc25 +0.26%)がある。
# 偽陽性7本からの当てはめで母集団の分布は不明なので、広げる前に報告書の§6を読むこと。
DESYNC_SHORTFALL_TOLERANCE = 0.003

# 最終ステージのステージ記録のスコアが、ステージの**終了時**の値であるタイトル。この値との一致を
# 「最後まで記録どおりに再生された」証拠に使えるのはこれらだけ(docs/decisions/0094)。
# th10以降のこの値は、パーサー2.0.0より前に作られたジョブレコードでは**開始時**のスコアで、
# 再生時は面の開始にこの値で上書きされるため、最終面に入るだけで(1面だけのリプレイなら開始直後の
# 0点で)必ず一致してしまう。2.0.0以降はヘッダのスコアから導いた値なので、照合に足しても意味が無い。
# 古いジョブの再実行があるので、対象は広げないこと。
FINAL_STAGE_SCORE_AT_STAGE_END_GAMES = frozenset({"th06", "th06c", "th06nc", "th07", "th08"})


def wait_for_log_marker(log_path, marker, timeout, poll_interval=0.1, log_all=False, seen_lines=None, log=print):
    if seen_lines is None:
        seen_lines = set()
    t0 = time.time()
    while time.time() - t0 < timeout:
        if os.path.exists(log_path):
            with open(log_path, encoding="utf-8", errors="replace") as f:
                lines = f.readlines()
            for line in lines:
                if line in seen_lines:
                    continue
                seen_lines.add(line)
                if log_all:
                    log(f"MODログ: {line.strip()}")
                if marker in line:
                    return time.time()
        time.sleep(poll_interval)
    return None


# ---------------------------------------------------------------------------
# リプレイの再生を確定したキー入力の時刻(配信版のカット開始位置、Issue #266)
# ---------------------------------------------------------------------------
# 全タイトルのMOD(`mods/thNN_replay_autoplay/dllmain.cpp`)は、メニュー操作のキーを押す
# **直前**に`Step N: ...`の行をログへ出し、最後のキー(再生を確定するEnter)を押してから
# `sequence complete`の行を出す。そこで`sequence complete`より前の**最後の**Step行を、
# 再生を確定したキーとみなす(Step番号・文言はタイトルで違う)。MODを足すときはこの並びを守ること。
MENU_STEP_LOG_RE = re.compile(r"\] Step \d+: ")
SEQUENCE_COMPLETE_LOG = "sequence complete"
# MODログの行頭の時刻(`mods/core/log.cpp`、`GetLocalTime()`のローカル時刻・日付なし)。
_LOG_LINE_TIME_RE = re.compile(r"^\[(\d{2}):(\d{2}):(\d{2})\.(\d{3})\] ")
# 同期マーカー行(`recording/sync_marker.py`)。行頭のローカル時刻と壁時計のepoch秒の両方を
# 持つので、ローカル時刻→epoch秒の換算(タイムゾーン差)を実測できる。
_SYNC_MARKER_EPOCH_RE = re.compile(r"SYNC_MARKER played epoch=([0-9.]+)")
_SECONDS_PER_DAY = 24 * 60 * 60


def _seconds_of_day(match):
    hour, minute, second, millis = (int(g) for g in match.groups())
    return hour * 3600 + minute * 60 + second + millis / 1000


def _nearest_epoch(seconds_of_day, offset, reference_epoch):
    """`seconds_of_day + offset`(日付を除いたepoch秒)を、`reference_epoch`に最も近い日付へ戻す。"""
    base = seconds_of_day + offset
    days = round((reference_epoch - base) / _SECONDS_PER_DAY)
    return base + days * _SECONDS_PER_DAY


def find_replay_start_epoch(log_path, reference_epoch=None):
    """MODがリプレイの再生を確定するキーを押した壁時計時刻(epoch秒)。見つからなければNone
    (`sequence complete`の行が無い=メニュー操作が完了していない場合も含む)。

    MODログの行頭時刻は`GetLocalTime()`(ミリ秒精度、日付なし)なので、同じログにある
    同期マーカー行(行頭のローカル時刻と`epoch=`の両方を持つ)からタイムゾーン差を実測して
    換算する。同期マーカーが無ければ、このプロセスのタイムゾーン(WineもPythonも同じ
    コンテナの`TZ`を見る)で換算する。`GetLocalTime()`はスピードハック(QPC等の偽装、
    `mods/clock/speed_hack.cpp`)の対象外なので、倍速録画でも実時間のまま。

    `reference_epoch`(既定は現在時刻)は日付を補うための目安で、ログ時刻の前後12時間以内なら
    よい(日付をまたいだ録画のため)。
    """
    try:
        with open(log_path, errors="replace") as f:
            lines = f.readlines()
    except OSError:
        return None
    last_step_sod = None
    start_sod = None
    offset = None
    for line in lines:
        time_match = _LOG_LINE_TIME_RE.match(line)
        if not time_match:
            continue
        if start_sod is None:
            if MENU_STEP_LOG_RE.search(line):
                last_step_sod = _seconds_of_day(time_match)
            elif SEQUENCE_COMPLETE_LOG in line:
                start_sod = last_step_sod
        marker_match = _SYNC_MARKER_EPOCH_RE.search(line)
        if marker_match:
            offset = float(marker_match.group(1)) - _seconds_of_day(time_match)
    if start_sod is None:
        return None
    if reference_epoch is None:
        reference_epoch = time.time()
    if offset is None:
        # どちらの方式でも offset は「ローカル0時のepoch秒」。日付が1日ずれていても
        # _nearest_epoch() が直す。
        local_midnight = datetime.datetime.fromtimestamp(reference_epoch).replace(
            hour=0, minute=0, second=0, microsecond=0)
        offset = local_midnight.timestamp()
    return _nearest_epoch(start_sod, offset, reference_epoch)


# ---------------------------------------------------------------------------
# フレーム同期キャプチャ(Issue #389、`recording/framesync.py`)が読む行
# ---------------------------------------------------------------------------
# 書式は `mods/core/log_contract.h`(`kFrameSync*Fmt`)。変えるときは両側を直すこと。
FRAME_SYNC_CAPTURE_START_LOG = "FrameSync: capture start"
FRAME_SYNC_CAPTURE_STOPPED_LOG = "FrameSync: capture stopped"
FRAME_SYNC_CAPTURE_START_RE = re.compile(
    r"FrameSync: capture start width=(\d+) height=(\d+) d3dfmt=\d+ pix_fmt=(\w+)")
FRAME_SYNC_CAPTURE_STOPPED_RE = re.compile(r"FrameSync: capture stopped frames_written=(\d+)")
FRAME_SYNC_UNTHROTTLED_RE = re.compile(r"FrameSync: unthrottled=1 at frame=(\d+)")
# メニュー操作の区間はゲームが実時間60Hzで進む(MODのメニュー待ち、`mods/core/time_scale.h`)ので、
# MODログの時刻の差(実時間)にこれを掛ければフレーム数になる。
FRAME_SYNC_MENU_FRAME_RATE_HZ = 60.0


def read_log_text(log_path):
    try:
        with open(log_path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def read_frame_sync_capture_start(log_path):
    """`FrameSync: capture start`の行から(幅, 高さ, ffmpegのpix_fmt)を読む。無ければNone。"""
    m = FRAME_SYNC_CAPTURE_START_RE.search(read_log_text(log_path))
    return (int(m.group(1)), int(m.group(2)), m.group(3)) if m else None


def read_frame_sync_frames_written(log_path):
    """`FrameSync: capture stopped`の行からMODが書き出したフレーム数を読む。無ければNone。"""
    m = FRAME_SYNC_CAPTURE_STOPPED_RE.search(read_log_text(log_path))
    return int(m.group(1)) if m else None


def read_frame_sync_unthrottled_frame(log_path):
    """メニュー操作が終わり、リプレイの再生を始める(上限を解除する)ときのフレーム番号。無ければNone。"""
    m = FRAME_SYNC_UNTHROTTLED_RE.search(read_log_text(log_path))
    return int(m.group(1)) if m else None


def find_frame_sync_replay_start_frame(log_path):
    """リプレイの再生を確定するキーを押した時点のフレーム番号(動画の先頭が0)。分からなければNone。

    `find_replay_start_epoch()`のフレーム同期版。フレーム同期の録画は動画の時間(フレーム番号)が
    基準で壁時計時刻を使えないため、**上限を解除した行のフレーム番号**(`FrameSync: unthrottled=1
    at frame=N`)から、その行と`sequence complete`より前の最後のStep行との**実時間の差**
    (MODログの行頭時刻)を、メニュー区間のフレームレート(60Hz)で遡って求める。メニュー区間は
    実時間60Hzで進むので誤差は数フレームで、配信版の開始位置(その1秒手前)には影響しない。
    """
    last_step_sod = None
    unthrottled_sod = None
    unthrottled_frame = None
    for line in read_log_text(log_path).splitlines():
        time_match = _LOG_LINE_TIME_RE.match(line)
        if not time_match:
            continue
        if SEQUENCE_COMPLETE_LOG in line:
            break
        if MENU_STEP_LOG_RE.search(line):
            last_step_sod = _seconds_of_day(time_match)
        unthrottled = FRAME_SYNC_UNTHROTTLED_RE.search(line)
        if unthrottled and unthrottled_frame is None:
            unthrottled_frame = int(unthrottled.group(1))
            unthrottled_sod = _seconds_of_day(time_match)
    if last_step_sod is None or unthrottled_frame is None:
        return None
    # 日付をまたいだ場合(23:59→00:00)のため、差は1日を法とする。
    elapsed = (unthrottled_sod - last_step_sod) % _SECONDS_PER_DAY
    return max(0, unthrottled_frame - round(elapsed * FRAME_SYNC_MENU_FRAME_RATE_HZ))


def read_verified_scores(log_path, game_id):
    """MODのScoreMonitorログから、ゴミ値を除いた画面表示相当スコアを記録順の
    リストで読み取る(有効なサンプルが1つも無ければ空リスト)。

    th07/th08(ポインタ間接参照方式)は状態構造体が解放された直後に別用途で
    再利用されたメモリを読んでしまう「ゴミ値」サンプルが末尾に記録されることが
    ある。グレイズが現実的な上限を超える/負の値になっているサンプル
    (GRAZE_GARBAGE_MAX参照)はこの時点で除外するが、**グレイズは直前のまま
    スコアだけ壊れるパターンもあり、この段階のフィルタだけでは検知しきれない**
    (touhou-recorder reports/54でth07 ver1.00bにて実機確認)。呼び出し側
    (check_replay_desync())は「最後の1件」ではなく「記録全体のどこかに記録
    スコアと完全一致するサンプルがあるか」で判定することでこれに対処する。"""
    if not os.path.exists(log_path):
        return []
    with open(log_path, encoding="utf-8", errors="replace") as f:
        text = f.read()
    multiplier = GAME_SCORE_MULTIPLIERS.get(game_id, 1)
    scores = []
    for m in SCORE_MONITOR_RE.finditer(text):
        score, graze = int(m.group(1)), int(m.group(4))
        if graze < 0 or graze > GRAZE_GARBAGE_MAX:
            continue
        scores.append(score * multiplier)
    return scores


def is_score_zero(config, expected_score, scores=None):
    """スコア監視のあるタイトルで、期待スコアが0より大きいのに最後まで0だったか(Issue #324)。

    メニュー操作を取りこぼしてリプレイが始まらず、Practiceステージ選択画面などの静止で終了検知されて
    リプレイが映っていない動画が完成品として配信されてしまう不具合を防ぐため、この条件に合致した
    録画試行は破棄してリトライする。

    ゲームデータのバージョン差によるスコア読み取り失敗と区別するため、MODのスコア監視ログが1件も
    得られなかった場合(`not scores`)や、ゲーム自体にスコア監視が無いタイトル(`th09`)、期待スコアが
    0以下の場合はリトライ対象としない。また、正常なプレイであればリプレイ記録スコアが正である限り
    再生中に必ずスコアは正になるため、正常な録画を誤って破棄することはない。
    """
    if config.game_id not in GAME_SCORE_MULTIPLIERS:
        return False
    if expected_score is None:
        return False
    try:
        if int(expected_score) <= 0:
            return False
    except (ValueError, TypeError):
        return False
    if scores is None:
        scores = read_verified_scores(config.log_path, config.game_id)
    if not scores:
        return False
    return max(scores) == 0


def check_replay_desync(config, expected_score, log=print, scores=None, final_stage_score=None):
    """録画中に記録されたゲーム内スコアの推移と、リプレイファイルに記録された
    最終スコアを突き合わせ、リプレイずれ(デシンク)が疑われるかを判定する
    (Issue #103)。

    MODがRVA直指定で読んでいる生値に基づく検証であり、信頼性が高いとは言えない
    (ゲームデータのバージョン差で無意味な値になりうる、reports/53)。そのため
    不一致を検知しても自動リトライ・失敗扱いはせず、警告として記録するだけに
    留める(呼び出し側がJobsTableへ書き込み、ユーザーには注意書きとして表示する)。

    判定は「記録全体(ゴミ値フィルタ後)のどこかに記録スコアとちょうど一致する
    サンプルがあるか」で行う。スコアは正常なプレイ中は単調非減少で、記録スコア
    ちょうどの値に到達するのは「そこでリプレイ再生が記録時と同じ結果まで到達
    した」ことの動かぬ証拠になる(ゴミ値が偶然ちょうど記録スコアと一致する確率は
    無視できるほど小さい)ため、一致した後に何が起きようと(=末尾のゴミ値で
    最終サンプルが壊れていようと)判定は揺るがない(touhou-recorder
    reports/54_phase54_th07_ver100b_reverification.md、旧: 末尾サンプルのみを
    見る実装ではこの末尾ゴミ値パターンを誤って不一致と判定していた)。

    次のどちらかでも一致とみなす(偽陽性の対策、同報告書 §5)。
    - P2: 最終ステージのステージ記録のスコア(`final_stage_score`)と完全一致するサンプルがある
      (th06系はヘッダのスコアと最終ステージの記録が食い違うリプレイがある)。この値が面の終了時の
      スコアであるタイトル(`FINAL_STAGE_SCORE_AT_STAGE_END_GAMES`)だけに適用する。
    - P3: 最大値が記録スコアを下回り、その差が記録スコアの`DESYNC_SHORTFALL_TOLERANCE`以内。

    戻り値: True=不一致(リプレイずれの疑い)、False=一致、None=検証できなかった
    (期待スコア未取得、またはMODのログから有効なスコアが読み取れなかった)。
    """
    if expected_score is None:
        return None
    # スコア監視の無いタイトル(th09)はMODが`score=0`固定のログを出すため、照合すると
    # 常に不一致(true)になってしまう。検証不能(None)として扱う。
    if config.game_id not in GAME_SCORE_MULTIPLIERS:
        return None
    if scores is None:
        scores = read_verified_scores(config.log_path, config.game_id)
    if not scores:
        log("リプレイずれ検証: MODのスコアログが取得できなかったため検証をスキップしました")
        return None
    if expected_score in scores:
        log(f"リプレイずれ検証: 記録スコア({expected_score})と一致するサンプルを確認しました")
        return False
    if (config.game_id in FINAL_STAGE_SCORE_AT_STAGE_END_GAMES
            and final_stage_score is not None and final_stage_score in scores):
        log(f"リプレイずれ検証: 最終ステージの記録スコア({final_stage_score})と一致するサンプルを確認しました")
        return False
    shortfall = expected_score - max(scores)
    if 0 < shortfall <= expected_score * DESYNC_SHORTFALL_TOLERANCE:
        log(
            f"リプレイずれ検証: 最大値({max(scores)})が記録スコア({expected_score})をわずかに下回るだけ"
            f"(差{shortfall}、許容{DESYNC_SHORTFALL_TOLERANCE:.1%})のため、ずれ無しとみなします"
        )
        return False
    log(
        f"WARNING: リプレイずれの可能性があります。記録スコア({expected_score})と一致する"
        f"サンプルが見つかりませんでした(最終観測値: {scores[-1]})"
    )
    return True
