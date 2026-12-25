// The UI host service, web side. Raw JSON messages are validated and delivered through a local
// handler set. The DOM label renderer stays in the web label loop; the native label sink methods
// report that this host does not provide them.

import type { HostLabelBindingChange, HostUi, HostUiStats } from '../types.ts';
import { parseStrictJson, validateMessageName } from './strict-json.ts';

function emptyStats(): HostUiStats {
	return {
		messageErrors: 0,
		messageDroppedPreStart: 0,
		labelBindingsStale: 0,
		labelBindingsEarlyDropped: 0,
		labelBindingsCapacityDropped: 0,
		labelSnapshotsDropped: 0,
		labelSnapshotsStale: 0,
		labelMalformed: 0,
		labelCrossingHidden: 0,
	};
}

/** Makes the web UI message service. */
export function createWebUiService(): HostUi {
	const handlers = new Set<(name: string, json: string) => void>();
	let messageErrors = 0;
	const unsupported = (method: string): never => {
		throw new Error(`null3D: host.ui.${method} is not supported by the web host.`);
	};
	return {
		sendMessage(name: string, json: string): void {
			try {
				validateMessageName(name);
				parseStrictJson(json);
			} catch (error) {
				messageErrors++;
				throw error;
			}
			for (const handler of [...handlers]) handler(name, json);
		},
		onMessage(handler: (name: string, json: string) => void): () => void {
			if (typeof handler !== 'function')
				throw new TypeError('a message handler must be a function.');
			handlers.add(handler);
			return () => {
				handlers.delete(handler);
			};
		},
		observeLabelBindings(_handler: (change: HostLabelBindingChange) => void): () => void {
			return unsupported('observeLabelBindings');
		},
		sendLabelFrame(_snapshot: ArrayBuffer): void {
			unsupported('sendLabelFrame');
		},
		clearLabels(_viewToken: number): void {
			unsupported('clearLabels');
		},
		stats(): HostUiStats {
			return { ...emptyStats(), messageErrors };
		},
	};
}
