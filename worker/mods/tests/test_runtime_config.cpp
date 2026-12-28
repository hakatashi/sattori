// 環境変数の読み取り(core/runtime_config.h)。
#include "core/runtime_config.h"
#include "tests/test.h"
#include <map>

using namespace autoplay;

namespace {
RuntimeConfig Parse(std::map<std::string, std::string> env) {
    return ParseRuntimeConfig([&](const char* name) -> const char* {
        auto it = env.find(name);
        return it == env.end() ? nullptr : it->second.c_str();
    });
}
}  // namespace

TEST(RuntimeConfigDefaults) {
    RuntimeConfig c = Parse({});
    CHECK(!c.FrameSyncEnabled());
    CHECK(!c.d3d11DecodeBc7);
    CHECK(!c.d3dxAreaFilterDisabled);
}

TEST(RuntimeConfigParsesValues) {
    RuntimeConfig c = Parse({{"D3D11_DECODE_BC7", "1"}, {"D3DX_AREA_FILTER", "0"}});
    CHECK(c.d3d11DecodeBc7);
    CHECK(c.d3dxAreaFilterDisabled);
    c = Parse({{"D3D11_DECODE_BC7", "0"}, {"D3DX_AREA_FILTER", "1"}});
    CHECK(!c.d3d11DecodeBc7);
    CHECK(!c.d3dxAreaFilterDisabled);
}

TEST(RuntimeConfigTruncatesLongPath) {
    std::string longPath(400, 'a');
    RuntimeConfig c = Parse({{"FRAME_SYNC_PIPE", longPath}});
    CHECK_EQ(std::string(c.frameSyncPipe).size(), sizeof(c.frameSyncPipe) - 1);
}
