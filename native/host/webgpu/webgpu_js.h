#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstdint>
#include <memory>

namespace null3d::host {

class EventLoop;

namespace webgpu {
class Bridge;
}

// Installs globalThis.__null3dHost.gpu, globalThis.navigator.gpu (when navigator is absent, or adds
// gpu to an existing navigator object) and the WebGPU usage and map-mode constants. The JavaScript
// thread owns every call; async completions are posted back to the loop.
bool InstallWebGpuHooks(
	EventLoop& loop, JSObjectRef controls, std::shared_ptr<webgpu::Bridge> bridge,
	uint32_t scene_canvas_token, JSValueRef* exception);

} // namespace null3d::host
