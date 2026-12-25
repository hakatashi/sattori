"""録画の生データを、変換と並列にS3へアップロードするバックグラウンドスレッド(Issue #263)。

生データは「変換から再開するためのチェックポイント」と「変換前の動画」の配信を兼ねる。
自宅ワーカーではアップロードに数分かかりうるので、変換を待たせずに裏で進める。

使う側(`entrypoint.py`)の約束は2つ:

- **`done` にする前に `wait()` を呼ぶ**。生データも配信物なので、揃わないまま完了にしない。
- **失敗を通知する前に `settle()` を呼ぶ**。通知するとワーカーが終了させられることがあり、
  アップロードが途中だと次の試行が録画からやり直しになる。
"""
import threading


class RawVideoUpload:
    def __init__(self, upload, log=print):
        """`upload(on_progress)` はアップロードを最後まで行う関数。`on_progress` には転送済み
        バイト数の累計が渡される(`entrypoint.upload_video()` の間引きに従う)。"""
        self._upload = upload
        self._log = log
        self._lock = threading.Lock()
        self._transferred = 0
        self._listener = None
        self._error = None
        self._thread = threading.Thread(target=self._run, name="raw-video-upload", daemon=True)

    def start(self):
        self._thread.start()
        return self

    @property
    def transferred(self):
        """最後に報告された転送済みバイト数。"""
        with self._lock:
            return self._transferred

    def _on_progress(self, transferred):
        with self._lock:
            self._transferred = transferred
            listener = self._listener
        if listener is not None:
            listener(transferred)

    def _run(self):
        try:
            self._upload(self._on_progress)
        except Exception as err:  # noqa: BLE001 - 呼び出し側のスレッドで wait() が投げ直す
            self._error = err
            self._log(f"生データのアップロードに失敗しました: {err}")

    def wait(self, on_progress=None):
        """終わるまで待つ。失敗していれば、その例外を投げる。"""
        with self._lock:
            self._listener = on_progress
        self._thread.join()
        if self._error is not None:
            raise self._error

    def settle(self):
        """成否を問わず終わるまで待つ(例外は投げない)。"""
        self._thread.join()
