#pragma once
#include <windows.h>

// DirectSound(dsound.dll)のサウンドバッファの生成を捕まえ、フレーム同期の仮想ミキサ
// (audio/virtual/dsound_mixer)へ通知するフック。音声そのものには手を加えない。
//
// フック連鎖:
//   IAT フック: dsound.dll!DirectSoundCreate8 (Ordinal 11)
//     -> vtable フック: IDirectSound8::CreateSoundBuffer (vtable[3])
//     -> vtable フック: IDirectSound8::DuplicateSoundBuffer (vtable[5])

namespace autoplay {

// DLL_PROCESS_ATTACH の最初期(ゲームが DirectSoundCreate8 を呼ぶ前)に呼ぶこと。
bool InstallDSoundHook();

namespace dsound {
using BufferCreatedCallback = void (*)(void* buffer, const void* desc, bool isPrimary);
using BufferDuplicatedCallback = void (*)(void* original, void* duplicate);
void SetBufferCallbacks(BufferCreatedCallback onCreated, BufferDuplicatedCallback onDuplicated);
}  // namespace dsound

} // namespace autoplay
