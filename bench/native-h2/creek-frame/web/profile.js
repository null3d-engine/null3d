// Runs in a page before any of its scripts. `globalThis.__adapterProfile` narrows what the page sees
// of the GPU: its features, its limits and the canvas format. A page on a desktop GPU then makes the
// choices that it makes on a phone. The recorded page and the reference page both run it.
(() => {
	const profile = globalThis.__adapterProfile;
	if (!profile) return;
	if (profile.canvasFormat) GPU.prototype.getPreferredCanvasFormat = () => profile.canvasFormat;

	const features = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, 'features');
	if (profile.features)
		Object.defineProperty(GPUAdapter.prototype, 'features', {
			get() {
				const offered = features.get.call(this);
				return new Set(profile.features.filter((name) => offered.has(name)));
			},
		});
	const limits = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, 'limits');
	if (profile.limits)
		Object.defineProperty(GPUAdapter.prototype, 'limits', {
			get() {
				const offered = limits.get.call(this);
				const capped = {};
				for (const name in offered)
					if (typeof offered[name] === 'number')
						capped[name] = Math.min(
							offered[name],
							profile.limits[name] ?? Number.POSITIVE_INFINITY,
						);
				return capped;
			},
		});
})();
