// A tiny native entry for the label probe activity: reports a ready start immediately.
globalThis.__null3dNativeStart = async function (token) {
	__null3dHost.reportStart(token, true, null);
};
