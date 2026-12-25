// A native start fixture: records the start arguments and reports a ready result.
globalThis.__nativeStartCalls = [];
globalThis.__null3dNativeStart = async (token, entry, preset, input) => {
	__nativeStartCalls.push([
		token,
		entry,
		preset,
		input,
		globalThis.__null3dStartOptions,
		globalThis.__null3dSurface,
	]);
	__null3dHost.reportStart(token, true, null);
};
