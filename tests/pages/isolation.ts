// Checks that the page is cross-origin isolated and that the threaded WebAssembly build loads with
// shared memory. Open it in any browser; the result also goes to the dev server's collector.
import { coreUrls, startCore } from '@null3d/engine/internal';
import { coreInitialPages } from './lib/core-memory';
import { run } from './lib/result';

/** The maximum size, in 64 KB pages, of the shared memory this check creates: 1 GiB. */
const MAXIMUM_PAGES = 16384;

run('isolation', async () => {
	const isolated = globalThis.crossOriginIsolated === true;
	let threaded = false;
	if (isolated) {
		const memory = new WebAssembly.Memory({
			initial: await coreInitialPages(),
			maximum: MAXIMUM_PAGES,
			shared: true,
		});
		const module = await WebAssembly.compileStreaming(fetch(coreUrls('threaded').wasm.webgpu));
		const { glue } = await startCore('threaded', module, memory);
		threaded = glue.isThreadedBuild();
	}
	return {
		crossOriginIsolated: isolated,
		sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
		threaded,
	};
});
