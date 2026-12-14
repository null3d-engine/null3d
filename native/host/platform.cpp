#include "platform.h"

namespace null3d::host {

SurfaceSelection ChooseSurfaceConfiguration(
	const SurfaceCapabilities& capabilities, uint32_t width, uint32_t height, bool transparent) {
	SurfaceSelection selection;
	if (width == 0 || height == 0) {
		selection.error = "surface width and height must be positive";
		return selection;
	}
	if (capabilities.formats.empty()) {
		selection.error = "surface offers no format";
		return selection;
	}
	if (transparent && !capabilities.supports_transparent) {
		selection.error = "surface does not support transparency";
		return selection;
	}
	selection.configuration.width = width;
	selection.configuration.height = height;
	selection.configuration.format = capabilities.formats.front();
	selection.configuration.alpha_mode = transparent ? AlphaMode::Premultiplied : AlphaMode::Opaque;
	selection.ok = true;
	return selection;
}

} // namespace null3d::host
