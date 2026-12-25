// Runs the store's cases on the page and in a worker. `window.store` lets a test save, read and
// close the page at a moment of its own.
import { openStore } from '@null3d/engine/store';
import { run } from './lib/result';
import { storeCases } from './lib/store-cases';

declare global {
	interface Window {
		openStore: typeof openStore;
	}
}
window.openStore = openStore;

function inWorker(): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(new URL('./store-worker.ts', import.meta.url), { type: 'module' });
		worker.onerror = (event) => reject(new Error(event.message));
		worker.onmessage = ({ data }: MessageEvent<{ passed?: string[]; error?: string }>) => {
			worker.terminate();
			if (data.passed) resolve(data.passed);
			else reject(new Error(`in the worker, ${data.error}`));
		};
	});
}

run('store', async () => {
	if (new URLSearchParams(location.search).has('idle')) return { page: [], worker: [] };
	return { page: await storeCases(), worker: await inWorker() };
});
