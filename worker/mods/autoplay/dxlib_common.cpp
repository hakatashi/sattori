#include "autoplay/dxlib_common.h"
#include "audio/virtual/wasapi_mixer.h"
#include "clock/virtual_clock.h"
#include "core/log.h"
#include "core/pe_iat.h"
#include "core/runtime_config.h"
#include "input/dxlib_input.h"
#include "present/bus.h"
#include <wchar.h>

namespace autoplay::dxlib {

namespace {

// DXライブラリは音声APIを CoCreateInstance で作る(CLSID_MMDeviceEnumerator の生成と mmdevapi.dll の
// ロードを確認済み。dsound.dll・XAudio2 は使わない、touhou-recorder reports/89)。生成された
// IMMDeviceEnumerator をフレーム同期の仮想ミキサ(audio/virtual/wasapi_mixer)へ渡す。
typedef HRESULT(WINAPI* CoCreateInstance_t)(REFCLSID, LPUNKNOWN, DWORD, REFIID, LPVOID*);
CoCreateInstance_t g_origCoCreateInstance = nullptr;
const GUID kCLSID_MMDeviceEnumerator = {0xbcde0395, 0xe52f, 0x467c, {0x8e, 0x3d, 0xc4, 0x57, 0x92, 0x91, 0x69, 0x2e}};

HRESULT WINAPI MyCoCreateInstance(REFCLSID rclsid, LPUNKNOWN outer, DWORD ctx, REFIID riid, LPVOID* ppv) {
    HRESULT hr = g_origCoCreateInstance(rclsid, outer, ctx, riid, ppv);
    if (SUCCEEDED(hr) && ppv && *ppv && IsEqualGUID(rclsid, kCLSID_MMDeviceEnumerator) &&
        audio::wasapi_mixer::Active()) {
        audio::wasapi_mixer::HookMMDeviceEnumerator(*ppv);
    }
    return hr;
}

void* WrapCoCreateInstance(void* real) {
    if (!g_origCoCreateInstance) g_origCoCreateInstance = (CoCreateInstance_t)real;
    return (void*)MyCoCreateInstance;
}

struct DialogSearch {
    DWORD pid;
    HWND found;
};

BOOL CALLBACK FindDialogProc(HWND hwnd, LPARAM lparam) {
    auto* search = (DialogSearch*)lparam;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid != search->pid) return TRUE;
    if (!IsWindowVisible(hwnd)) return TRUE;

    wchar_t cls[64] = {0};
    GetClassNameW(hwnd, cls, 64);
    if (wcscmp(cls, L"#32770") != 0) return TRUE;  // ダイアログの標準クラス

    search->found = hwnd;
    return FALSE;
}

}  // namespace

void InstallHooks(const Options& options) {
    // 入力(本物の取得に失敗していても差し替える)。
    RegisterInputOverrides(options.hookAsyncKeyState);

    if (Config().FrameSyncEnabled()) {
        procaddr::Override("QueryPerformanceCounter", virtual_clock::WrapQueryPerformanceCounter);
        procaddr::Override("timeGetTime", virtual_clock::WrapTimeGetTime);
        procaddr::Override("GetTickCount", virtual_clock::WrapGetTickCount);
        procaddr::Override("GetTickCount64", virtual_clock::WrapGetTickCount64);
        procaddr::Override("Sleep", virtual_clock::WrapSleep);
        procaddr::Override("WaitForSingleObject", virtual_clock::WrapWaitForSingleObject);
        procaddr::Override("D3D11CreateDevice", present::WrapD3D11CreateDevice);
        procaddr::Override("D3D11CreateDeviceAndSwapChain",
                           present::WrapD3D11CreateDeviceAndSwapChain);
        procaddr::Override("CreateDXGIFactory", present::WrapCreateDXGIFactory);
        procaddr::Override("CreateDXGIFactory1", present::WrapCreateDXGIFactory1);
        procaddr::Override("CreateDXGIFactory2", present::WrapCreateDXGIFactory2);
        procaddr::Override("CoCreateInstance", WrapCoCreateInstance);
        // exe の IAT には無い(GetProcAddress 経由で捕捉する)が、念のため試みる。
        iat::HookTyped(nullptr, "ole32.dll", "CoCreateInstance", &MyCoCreateInstance,
                       &g_origCoCreateInstance);
    }

    procaddr::Install();
}

HWND FindStartupDialog(DWORD pid) {
    DialogSearch search{pid, nullptr};
    EnumWindows(FindDialogProc, (LPARAM)&search);
    return search.found;
}

}  // namespace autoplay::dxlib
