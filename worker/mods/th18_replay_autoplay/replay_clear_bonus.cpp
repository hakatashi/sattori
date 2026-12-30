#include "th18_replay_autoplay/replay_clear_bonus.h"

#include <windows.h>

#include <cstdint>
#include <cstring>

#include "core/log.h"

// アドレスはth18.exe ver1.00aの絶対VA(ASLR無効、image base 0x400000)。thprac_th18.cppと同じ値。
namespace {

// リプレイの最後の面では、面クリアの処理の先頭にある2つの je 0x44480d(0f 84 rel32)のどちらかで
// 再生の終了(call 0x4588f0)へ飛ぶ。1つ目はExtra、2つ目は次の面の記録が無いとき。
struct JumpSite {
    uintptr_t va;
    uint8_t expected[6];
};
constexpr JumpSite kSites[] = {
    {0x444676, {0x0f, 0x84, 0x91, 0x01, 0x00, 0x00}},
    {0x44468c, {0x0f, 0x84, 0x7b, 0x01, 0x00, 0x00}},
};

template <typename T>
T& At(uintptr_t va) { return *reinterpret_cast<T*>(va); }

}  // namespace

extern "C" {

__attribute__((force_align_arg_pointer)) void __cdecl Th18AddReplayClearBonus() {
    const uint32_t modeFlags = At<uint32_t>(0x4cccc8);
    if (modeFlags & 0x20) return;  // スペルプラクティスの記録にはボーナスが無い

    uint32_t& score = At<uint32_t>(0x4cccfc);  // 表示値の1/10
    const uint32_t before = score;
    const uint32_t stage = At<uint32_t>(0x4cccdc);
    const uint32_t lives = At<uint32_t>(0x4ccd48);
    const uint32_t bombs = At<uint32_t>(0x4ccd58);
    // リプレイのUSER情報の到達面。8は全面クリア。
    const uintptr_t info = At<uintptr_t>(At<uintptr_t>(0x4cf418) + 0x18);
    const bool allClear = At<uint32_t>(info + 0xb8) == 8 && (stage == 6 || stage == 7);

    uint32_t units = stage;
    if (allClear) units += lives * 5 + bombs;
    score += units * 100000;
    autoplay::Log("Th18ReplayClearBonus: %u -> %u (stage=%u lives=%u bombs=%u allClear=%d)", before, score, stage,
                  lives, bombs, allClear);
}

void Th18ReplayEndStub();
}

// 2つのjeの飛び先。元の call 0x4588f0 の後ろ(0x444812)へ戻る。
asm(R"(
    .intel_syntax noprefix
    .globl _Th18ReplayEndStub
_Th18ReplayEndStub:
    pushad
    call _Th18AddReplayClearBonus
    popad
    mov eax, 0x4588f0
    call eax
    mov eax, 0x444812
    jmp eax
    .att_syntax prefix
)");

namespace autoplay::th18 {

bool InstallReplayClearBonus() {
    for (const JumpSite& site : kSites) {
        if (memcmp(reinterpret_cast<const void*>(site.va), site.expected, sizeof(site.expected)) != 0) {
            Log("Th18ReplayClearBonus: 0x%X の命令列が想定と違うため導入しません", (unsigned)site.va);
            return false;
        }
    }
    for (const JumpSite& site : kSites) {
        void* rel = reinterpret_cast<void*>(site.va + 2);
        const int32_t value = (int32_t)((uintptr_t)&Th18ReplayEndStub - (site.va + sizeof(site.expected)));
        DWORD oldProt;
        VirtualProtect(rel, sizeof(value), PAGE_EXECUTE_READWRITE, &oldProt);
        memcpy(rel, &value, sizeof(value));
        VirtualProtect(rel, sizeof(value), oldProt, &oldProt);
        FlushInstructionCache(GetCurrentProcess(), rel, sizeof(value));
    }
    Log("Th18ReplayClearBonus: installed");
    return true;
}

}  // namespace autoplay::th18
