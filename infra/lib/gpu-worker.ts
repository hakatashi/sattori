/** GPUワーカーのECRリポジトリ名。 */
export const GPU_WORKER_REPOSITORY_NAME = "sattori-worker-gpu";

/**
 * GPU用カスタムAMIのIDをCDKコンテキスト`gpuWorkerAmiIds`（リージョン→AMI ID）から引く。
 * AMIはリージョンを跨いで使えないため、リージョンをキーにして取り違えを防ぐ
 * （`build-gpu-worker-ami` skill）。未設定ならsynth自体を失敗させる——誤ってCPU系AMIの
 * ままGPU系を起動する事故を防ぐため（`docs/decisions/0046`）。
 */
export function gpuWorkerAmiIdFor(
  context: unknown,
  region: string,
): string {
  // `cdk synth -c gpuWorkerAmiIds='{...}'`で一時的に上書きした場合はJSON文字列で届く。
  const map: unknown = typeof context === "string" ? JSON.parse(context) : context;
  const amiId =
    typeof map === "object" && map !== null ? (map as Record<string, unknown>)[region] : undefined;
  if (typeof amiId !== "string" || !/^ami-[0-9a-f]+$/.test(amiId)) {
    throw new Error(
      `gpuWorkerAmiIds コンテキスト値に ${region} のAMI IDがありません。cdk.json の context に` +
        ` "gpuWorkerAmiIds": { "${region}": "ami-xxxx" } を設定してください` +
        "（`build-gpu-worker-ami` skill参照）。",
    );
  }
  return amiId;
}
