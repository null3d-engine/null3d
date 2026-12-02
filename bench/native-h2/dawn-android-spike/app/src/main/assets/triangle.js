(function () {
	var frameIndex = 0;

	// The angle settles after a short spin so the screenshot and the readback
	// see the same tilt. The value is written to a uniform buffer by the native
	// callback, which proves that JavaScript numbers reach the GPU.
	globalThis.__h2RunFrame = function () {
		var angle = 0.35 + Math.min(frameIndex, 30) * 0.01;
		var result = __h2Draw(angle, frameIndex);
		frameIndex += 1;
		return result;
	};
})();

// Reads the recorded steady frame's target through the native map bridge.
globalThis.__h2AfterDecode = function () {
	return __h2ReadBuffer();
};
