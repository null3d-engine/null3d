// Helper script for the Android smoke app. It answers one echo message and reports its start
// globals.

// biome-ignore lint/suspicious/noRedundantUseStrict: the script runs as a classic script in JavaScriptCore
'use strict';

const host = globalThis.__null3dHost;

host.setWorkerMessageHandler((message) => {
	if (!message || typeof message !== 'object') return;
	if (message.kind === 'echo') {
		host.postToMain({ kind: 'echo', value: message.value });
	} else if (message.kind === 'echo-buffer') {
		host.postToMain({ kind: 'echo-buffer', value: message.value }, [message.value]);
	}
});

host.postToMain({
	kind: 'ready',
	name: globalThis.__null3dWorkerName,
	startOptions: globalThis.__null3dStartOptions,
	readAsset: host.readAsset('worker.js').byteLength,
});
