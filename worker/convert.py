#!/usr/bin/env python3
"""録画結果を「ユーザーへ配信する1本」へ変換する後処理(Sattori ワーカー)。

**録画後の再エンコードは、どのタイトルでもこの1パスだけ**。次の3つを
1つの ffmpeg 呼び出し(1回の filter_complex)にまとめてある:

  1. リプレイ再生区間外のカット(Issue #266): メニューの自動操作と、終了検知を確定させる
     までの静止画面を落とす。範囲は録画側が決めて渡す(`recording/cut.py`)。
  2. 解像度合わせ: **720p・1080pに満たない録画だけ、そのすぐ上へ引き上げる** —— 後述。
  3. ウォーターマークの合成: 録画時ではなくここで行う。生動画は「変換前の動画」として
     そのまま配信するので、ウォーターマークを入れない。

あわせて、**映像・音声とも出力の0秒から始める**。音声の開始が映像より遅い入力をそのまま出すと、MP4上では先頭の「空編集」(elst)に
なり、ブラウザによっては先頭からの再生で無視されて音ズレする(Issue #301)。先頭を実際の
無音で埋める(`aresample=first_pts=0`)。

## 解像度の引き上げ先(720p・1080p)

引き上げる理由は、YouTube が動画を決まった解像度の段(720p・1080p)で配信することにある。
th07(640x480)のような低解像度録画は、そのままでは60fpsとして認識されない(reports/21)。
th20(1280x960)のように段の間にある録画は**下の段(720p)へ縮小して配信される**(Issue #284)。
そこで、高さが720px未満なら720pへ、720px超1080px未満なら1080pへ引き上げる。**ちょうど
720p・1080pの録画(th06ncの1280x720・1920x1080)はそのまま通す**。

出力解像度をアスペクト比を保って決めるのは共通で、「720pという呼称に引きずられて
1280x720(16:9)へ固定すると4:3コンテンツが横方向だけ引き伸ばされて歪む」(reports/21)
という制約も変わらない。

## 出力は配信版の1本だけ

「変換前の動画」としてユーザーへ渡すのは**録画の生データそのもの**で、ここでは作らない
(Issue #494、`docs/decisions/0097`)。
"""
import json
import subprocess
import time

# 解像度を引き上げる先の高さ(低い順)。モジュール docstring 参照。
TARGET_HEIGHTS = (720, 1080)
# on_progress コールバックを呼ぶ最小間隔(秒)。DynamoDBへの書き込み頻度を抑える。
PROGRESS_REPORT_INTERVAL_SEC = 10.0
# 出力へ固定するフレームレート。
NATIVE_FRAME_RATE_HZ = 60.0

# poster画像を切り出す位置(動画全体に対する割合)。0.9=末尾から数えて全体の90%地点。
# 終盤の弾幕が盛り上がったシーンを狙う(Issue #171、リプレイ再生終了後の何も無い
# 背景や選択画面が写り込む末尾ぎりぎりは避ける)。
POSTER_POSITION_RATIO = 0.9


def probe_resolution(input_path):
    out = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height", "-of", "json", input_path,
        ],
        capture_output=True, text=True, check=True,
    ).stdout
    stream = json.loads(out)["streams"][0]
    return stream["width"], stream["height"]


def probe_duration(input_path):
    """動画の総尺(秒)。取得できない場合は None。"""
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", input_path],
            capture_output=True, text=True, timeout=30,
        )
        return float(out.stdout.strip())
    except (subprocess.SubprocessError, ValueError, OSError):
        return None


def extract_poster_frame(input_path, output_path, *, position_ratio=POSTER_POSITION_RATIO, log=print):
    """配信版動画から `position_ratio` 地点の1フレームをJPEGとして切り出す(Issue #171)。

    それまでプレビュープレイヤーの`poster`には録画中最後のスクリーンショットを
    使い回していたが、それはリプレイ再生終了後の何も無い背景やリプレイ選択画面の
    ことが多く味気なかった。配信版動画自体から終盤(既定90%地点)のフレームを
    切り出すことで、弾幕が盛り上がっているシーンを狙う。

    `-ss`を`-i`より前に置く高速シークを使う(キーフレーム単位のため厳密に
    `position_ratio`ちょうどにはならないが、poster用途ではフレーム精度は不要で
    変換コストを増やさないことを優先する)。

    総尺の取得やffmpeg実行に失敗した場合は例外を投げず False を返す。呼び出し側は
    poster無しで続行してよい(=フロントは従来どおり進捗中スクリーンショットへ
    フォールバックするだけで、動画の再生自体には支障が無い)。
    """
    duration = probe_duration(input_path)
    if duration is None:
        log("WARNING: 動画の長さを取得できずposter画像の生成をスキップしました")
        return False
    seek_seconds = max(0.0, duration * position_ratio)
    cmd = [
        "ffmpeg", "-y", "-nostdin", "-ss", str(seek_seconds), "-i", input_path,
        "-frames:v", "1", "-q:v", "2", output_path,
    ]
    try:
        subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL, capture_output=True)
        return True
    except subprocess.CalledProcessError as err:
        log(f"WARNING: poster画像の生成に失敗しました: {err}")
        return False


def delivery_resolution(width, height):
    """配信版の解像度。720p・1080pに満たない録画はアスペクト比を保ってそのすぐ上の段へ
    引き上げ、どちらかちょうど、または1080pを超えるならそのまま返す(モジュール docstring 参照)。"""
    for target_height in TARGET_HEIGHTS:
        if height == target_height:
            return width, height
        if height < target_height:
            return round(width * target_height / height / 2) * 2, target_height
    return width, height


def _trim_args(cut_start, cut_end):
    args = []
    if cut_start:
        args.append(f"start={cut_start:.6f}")
    if cut_end is not None:
        args.append(f"end={cut_end:.6f}")
    return ":".join(args)


def build_convert_cmd(input_path, output_path, *, width, height,
                      watermark_path=None, watermark_width=428, cut_start=None, cut_end=None):
    """変換1回ぶんの ffmpeg コマンドを組み立てる(実行はしない。テストしやすくするため)。

    `cut_start`/`cut_end`は残す範囲(入力の時間軸の秒、Noneならその側はカットしない、
    `recording/cut.py`)。"""
    target_width, target_height = delivery_resolution(width, height)
    trim = _trim_args(cut_start, cut_end)
    origin = cut_start or 0.0

    video_filters = []
    if trim:
        video_filters.append(f"trim={trim}")
    if origin:
        # 残す範囲の先頭を0秒にする。
        video_filters.append(f"setpts=(PTS-{origin:.6f}/TB)")
    # 出力のフレームレートを固定する。生動画は元から60fpsなので枚数は変わらない。`start_time=0`で、
    # 映像の先頭が0秒より後ろにある入力も0秒から始める(最初のフレームを複製して埋める、Issue #301)。
    video_filters.append(f"fps={NATIVE_FRAME_RATE_HZ:g}:start_time=0")
    if (target_width, target_height) != (width, height):
        video_filters.append(f"scale={target_width}:{target_height}:flags=lanczos")

    graph = [f"[0:v]{','.join(video_filters)}[base]"]
    if watermark_path:
        # ウォーターマーク幅は既定428pxでも、変換後の画面の半分より広くはしない
        # (狭いウィンドウで画面の大半を覆ってしまうのを防ぐ)。
        wm_w = min(watermark_width, target_width // 2)
        graph.append(f"[1:v]scale={wm_w}:-1[wm]")
        graph.append("[base][wm]overlay=x=W-w-8:y=H-h-8:eof_action=pass[v]")
    else:
        graph.append("[base]null[v]")

    # 音声の先頭が0秒より後ろにあるなら、そこまでを
    # 実際の無音で埋める。埋めないとMP4上では先頭の空編集(elst)になり、ブラウザによっては
    # 先頭からの再生で無視されて音ズレする(Issue #301)。
    #
    # **カットより先に埋めること**。先に埋めると以降のptsはサンプル数の積算になり、
    # 再生時と同じ時間軸で切れる。
    audio_filters = ["aresample=first_pts=0"]
    if trim:
        audio_filters.append(f"atrim={trim}")
    if origin:
        audio_filters.append(f"asetpts=PTS-{origin:.6f}/TB")
    graph.append(f"[0:a]{','.join(audio_filters)}[a]")

    cmd = ["ffmpeg", "-y", "-nostdin", "-i", input_path]
    if watermark_path:
        # ウォーターマーク webm の VP9 アルファは libvpx 経由デコーダでないと
        # 不透明扱いになる(reports/18)。-c:v libvpx-vp9 を明示する。
        cmd += ["-c:v", "libvpx-vp9", "-i", watermark_path]
    cmd += ["-filter_complex", ";".join(graph), "-map", "[v]"]
    cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]
    # カット・無音埋めのため音声も必ず再エンコードする(`-c:a copy`できない)。
    cmd += ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]
    # moov atomを先頭に移す(faststart)。無指定だと末尾に置かれ、ブラウザでの
    # ストリーミング再生時に末尾へのRangeリクエストが追加で発生してしまう(Issue #90)。
    cmd += ["-movflags", "+faststart", output_path]
    return cmd


def convert_for_delivery(input_path, output_path, *, watermark_path=None, watermark_width=428,
                         on_progress=None, log=print, ffmpeg_log_path=None,
                         cut_start=None, cut_end=None):
    """録画結果を配信用の1本へ変換する(モジュール docstring 参照)。

    on_progress が指定されていれば、実際に変換処理が完了した**出力側の**動画時間
    (秒、float)をおよそ PROGRESS_REPORT_INTERVAL_SEC 秒間隔で呼び出す。この値は
    そのまま「コンテンツ秒数」として `replayInfo.estimatedDurationSeconds` と比較できる。

    ffmpeg_log_path を指定すると、`-progress` の生出力(frame=/fps=/bitrate=等、
    out_time_ms以外の全キー)をこのファイルへ書き出す。CloudWatch Logsへ全行流すと
    1ジョブで数千行に達し他のログを埋もれさせるため(Issue #58フォローアップ、実機の
    管理画面ログビューアで発覚)、録画時の`ffmpeg_video.log`
    (`recording/framesync.py`)と同じ方針でファイルへ退避し、呼び出し側(entrypoint.py)が
    変換完了後にS3(期限付き)へアップロードする。変換が失敗した場合のみ、診断のため
    末尾を`log()`(CloudWatch行き)にも残す。
    """
    width, height = probe_resolution(input_path)
    cmd = build_convert_cmd(
        input_path, output_path,
        width=width, height=height,
        watermark_path=watermark_path, watermark_width=watermark_width,
        cut_start=cut_start, cut_end=cut_end,
    )
    target_width, target_height = delivery_resolution(width, height)
    log(
        f"配信用に変換します: {width}x{height} -> {target_width}x{target_height} "
        f"(watermark={'あり' if watermark_path else 'なし'} "
        f"cut={cut_start}〜{cut_end})"
    )

    if on_progress is None:
        subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL)
        return

    # stderr を stdout にマージしてログへ流す(進捗追跡のため stdout をパイプで
    # 読む必要があるが、変換失敗時の診断情報(ffmpegのエラー出力)を捨てないため)。
    proc = subprocess.Popen(
        [cmd[0], "-progress", "pipe:1", "-nostats", *cmd[1:]],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    ffmpeg_log_file = open(ffmpeg_log_path, "w") if ffmpeg_log_path else None
    last_reported = 0.0
    try:
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            if ffmpeg_log_file:
                ffmpeg_log_file.write(line + "\n")
            if not line.startswith("out_time_ms="):
                continue
            try:
                # ffmpeg の `-progress` 出力は `out_time_ms` という名前だが、実体は
                # マイクロ秒単位(ffmpeg既知の命名の癖)。
                out_time_us = int(line.split("=", 1)[1])
            except ValueError:
                continue
            now = time.monotonic()
            if now - last_reported < PROGRESS_REPORT_INTERVAL_SEC:
                continue
            last_reported = now
            on_progress(out_time_us / 1_000_000)
    finally:
        if ffmpeg_log_file:
            ffmpeg_log_file.close()
    proc.wait()
    if proc.returncode != 0:
        if ffmpeg_log_path:
            try:
                with open(ffmpeg_log_path, "rb") as f:
                    tail = f.read()[-2000:]
                log(f"ffmpeg(配信用変換)ログ末尾: {tail.decode(errors='replace')}")
            except OSError:
                pass
        raise RuntimeError(f"ffmpeg による配信用変換に失敗しました (exit_code={proc.returncode})")
