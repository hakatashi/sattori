#include "audio/dsound.h"
#include "core/log.h"
#include "core/pe_iat.h"
#include "core/vtable_hook.h"

namespace autoplay {

// COM interface信頼のため、DirectX SDKヘッダを使わずABI互換な素の型のみで宣言する
// (input/dinput.cppと同じ方針)。

typedef HRESULT(WINAPI* DirectSoundCreate8_t)(const void* pcGuidDevice, void** ppDS8,
                                               void* pUnkOuter);
typedef HRESULT(WINAPI* CreateSoundBuffer_t)(void* pThis, const void* pcDSBufferDesc,
                                              void** ppDSBuffer, void* pUnkOuter);
typedef HRESULT(WINAPI* DuplicateSoundBuffer_t)(void* pThis, void* pDSBufferOriginal,
                                                 void** ppDSBufferDuplicate);

static DirectSoundCreate8_t g_origDirectSoundCreate8 = nullptr;
static CreateSoundBuffer_t g_origCreateSoundBuffer = nullptr;
static DuplicateSoundBuffer_t g_origDuplicateSoundBuffer = nullptr;

static dsound::BufferCreatedCallback g_onBufferCreated = nullptr;
static dsound::BufferDuplicatedCallback g_onBufferDuplicated = nullptr;

static const DWORD kDSBCAPS_PRIMARYBUFFER = 0x00000001;

// DSBUFFERDESC(dsound.h)のABI互換な素の型再宣言。
struct DSBufferDescMin {
    DWORD dwSize;
    DWORD dwFlags;
    DWORD dwBufferBytes;
    DWORD dwReserved;
    void* lpwfxFormat;
    GUID guid3DAlgorithm;
};

static HRESULT WINAPI MyCreateSoundBuffer(void* pThis, const void* pcDSBufferDesc,
                                           void** ppDSBuffer, void* pUnkOuter) {
    HRESULT hr = g_origCreateSoundBuffer(pThis, pcDSBufferDesc, ppDSBuffer, pUnkOuter);
    if (SUCCEEDED(hr) && ppDSBuffer && *ppDSBuffer && g_onBufferCreated) {
        const auto* desc = (const DSBufferDescMin*)pcDSBufferDesc;
        const bool isPrimary = desc && (desc->dwFlags & kDSBCAPS_PRIMARYBUFFER) != 0;
        g_onBufferCreated(*ppDSBuffer, pcDSBufferDesc, isPrimary);
    }
    return hr;
}

static HRESULT WINAPI MyDuplicateSoundBuffer(void* pThis, void* pDSBufferOriginal,
                                              void** ppDSBufferDuplicate) {
    HRESULT hr = g_origDuplicateSoundBuffer(pThis, pDSBufferOriginal, ppDSBufferDuplicate);
    if (SUCCEEDED(hr) && ppDSBufferDuplicate && *ppDSBufferDuplicate && g_onBufferDuplicated) {
        g_onBufferDuplicated(pDSBufferOriginal, *ppDSBufferDuplicate);
    }
    return hr;
}

static void HookDirectSoundVtable(void* ds8, const char* tag) {
    if (vtable::HookObject(ds8, 3, &MyCreateSoundBuffer, &g_origCreateSoundBuffer)) {
        Log("%s: hooked CreateSoundBuffer (vtable[3])", tag);
    } else {
        Log("%s: CreateSoundBuffer already hooked (shared vtable), skipping", tag);
    }
    if (g_onBufferDuplicated &&
        vtable::HookObject(ds8, 5, &MyDuplicateSoundBuffer, &g_origDuplicateSoundBuffer)) {
        Log("%s: hooked DuplicateSoundBuffer (vtable[5])", tag);
    }
}

static HRESULT WINAPI MyDirectSoundCreate8(const void* pcGuidDevice, void** ppDS8,
                                            void* pUnkOuter) {
    HRESULT hr = g_origDirectSoundCreate8(pcGuidDevice, ppDS8, pUnkOuter);
    if (SUCCEEDED(hr) && ppDS8 && *ppDS8) {
        HookDirectSoundVtable(*ppDS8, "DirectSoundCreate8");
    }
    return hr;
}

bool InstallDSoundHook() {
    // DirectSoundCreate8は名前ではなく序数(11)でインポートされている。
    bool ok = iat::HookTyped(nullptr, "dsound.dll", iat::Ordinal{11}, &MyDirectSoundCreate8,
                             &g_origDirectSoundCreate8);
    Log("InstallDSoundHook: IAT hook %s",
        ok ? "OK" : "FAILED (DirectSoundCreate8 ordinal 11 not found in IAT)");
    return ok;
}

namespace dsound {
void SetBufferCallbacks(BufferCreatedCallback onCreated, BufferDuplicatedCallback onDuplicated) {
    g_onBufferCreated = onCreated;
    g_onBufferDuplicated = onDuplicated;
}
}  // namespace dsound

} // namespace autoplay
