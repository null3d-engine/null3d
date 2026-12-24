// The worker of the native app's test of saved games. It runs the store's cases, or opens the store
// and saves each text that it gets.
import { openStore } from '@null3d/engine/store';
import { storeCases } from './lib/store-cases';

self.onmessage = async ({ data }: MessageEvent<string>) => {
	if (data === 'cases') {
		await storeCases().then(
			(passed) => self.postMessage({ passed }),
			(error: Error) => self.postMessage({ error: error.message }),
		);
		return;
	}
	const store = await openStore('progress');
	if (data !== 'open') await store.set('last', data);
};
