#include "th09_replay_autoplay/stage_start_score.h"

#include <windows.h>

#include <cstdint>
#include <cstring>

#include "core/log.h"
#include "core/log_contract.h"

// アドレスはth09.exe ver1.50aの絶対VA(ASLR無効、image base 0x400000)。
namespace {

// リプレイの面の読み込み(0x420840〜)で、記録のスコアをP1のスコアへ書き込む2命令:
//   4209b7: 8b 10     mov edx, [eax]      ; eax = P1の面の記録。先頭のu32が開始時のスコア
//   4209b9: 89 56 08  mov [esi+8], edx    ; esi = P1の成績の構造体(0x4a7dacのポインタの先)
// ちょうど5バイトなので、丸ごと call rel32 に置き換える。
constexpr uintptr_t kSite = 0x4209b7;
constexpr uint8_t kExpected[5] = {0x8b, 0x10, 0x89, 0x56, 0x08};

// 読み込む面の番号(0始まり。Matchモードは9)。
constexpr uintptr_t kStageIndexVa = 0x4a7e8c;
// リプレイのヘッダの+0x20に、P1の面の記録へのポインタが10個並ぶ(記録の無い面は0)。
constexpr int kStageSlots = 10;
constexpr uintptr_t kStageTableOffset = 0x20;

}  // namespace

extern "C" {

__attribute__((force_align_arg_pointer)) void __cdecl Th09LogStageStartScore(
    uint32_t played, const uint32_t* stageRecord, const uint8_t* replay) {
    const uint32_t* table = reinterpret_cast<const uint32_t*>(replay + kStageTableOffset);
    int last = -1;
    for (int i = 0; i < kStageSlots; i++) {
        if (table[i]) last = i;
    }
    autoplay::Log(autoplay::log_contract::kStageStartScoreFmt, *reinterpret_cast<const int*>(kStageIndexVa), last,
                  (unsigned)played, (unsigned)*stageRecord);
}

void Th09StageStartScoreStub();
}

// ebx はリプレイの管理オブジェクトで、+8 が展開済みのリプレイ。最後に元の2命令を実行して戻る。
asm(R"(
    .intel_syntax noprefix
    .globl _Th09StageStartScoreStub
_Th09StageStartScoreStub:
    pushfd
    pushad
    push dword ptr [ebx+8]
    push eax
    push dword ptr [esi+8]
    call _Th09LogStageStartScore
    add esp, 12
    popad
    popfd
    mov edx, dword ptr [eax]
    mov dword ptr [esi+8], edx
    ret
    .att_syntax prefix
)");

namespace autoplay::th09 {

bool InstallStageStartScoreLog() {
    void* site = reinterpret_cast<void*>(kSite);
    if (memcmp(site, kExpected, sizeof(kExpected)) != 0) {
        Log("Th09StageStartScore: 0x%X の命令列が想定と違うため導入しません", (unsigned)kSite);
        return false;
    }
    uint8_t patch[sizeof(kExpected)] = {0xe8};  // call rel32
    const int32_t rel = (int32_t)((uintptr_t)&Th09StageStartScoreStub - (kSite + sizeof(patch)));
    memcpy(patch + 1, &rel, sizeof(rel));
    DWORD oldProt;
    if (!VirtualProtect(site, sizeof(patch), PAGE_EXECUTE_READWRITE, &oldProt)) {
        Log("Th09StageStartScore: VirtualProtect に失敗したため導入しません");
        return false;
    }
    memcpy(site, patch, sizeof(patch));
    VirtualProtect(site, sizeof(patch), oldProt, &oldProt);
    FlushInstructionCache(GetCurrentProcess(), site, sizeof(patch));
    Log("Th09StageStartScore: installed");
    return true;
}

}  // namespace autoplay::th09
