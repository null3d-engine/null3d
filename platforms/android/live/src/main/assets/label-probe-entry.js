// Starts the label probe after the production sketch bundle has registered its presenter kit.
(async () => {
	const token = globalThis.__null3dStartToken;
	const kit = globalThis.__null3dLabelProbeKit;
	const fail = (message) => {
		if (typeof token === 'number') __null3dHost.reportStart(token, false, message);
	};
	if (typeof token !== 'number') fail('the probe start token is missing');
	else if (!kit || typeof kit.NativeLabelPresenter !== 'function')
		fail('the label presenter kit was not exposed; build the probe sketch with --label-probe');
	else __null3dHost.reportStart(token, true, null);
})();
