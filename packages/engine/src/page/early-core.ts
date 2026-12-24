// Starts the engine core's download as soon as the page's HTML arrives. The null3D Vite plugin adds
// this module to each built page whose scripts load the core, as a script of its own with no
// imports, so it runs one round trip after the HTML. The page's own scripts arrive in that same round
// trip but run only once all of them have downloaded, so the core would otherwise wait for them. The
// module picks the build and the GPU path as createEngine does, and leaves the response for the
// core's loader, which compiles it as it streams in. A page that never starts the engine leaves the
// response unread. The page's own options are not known yet, so a page that asks for another path
// makes the loader stop this download and start its own.
//
// It imports nothing, so its built file waits for no other file. The loader keeps its own copy of
// the slot's name, and a test checks that the two agree.

/** Where the response waits for the loader: a slot on the page's global object. */
const SLOT = Symbol.for('null3d.early-core');

// The same URL switch rule as the engine's other checks, written here so this module has no import
// for a bundler to split into a shared chunk.
declare const __NULL3D_DEV__: boolean | undefined;
declare const __NULL3D_URL_SWITCHES__: boolean | undefined;
const dev: boolean = typeof __NULL3D_DEV__ === 'undefined' ? true : __NULL3D_DEV__;
const urlSwitches: boolean =
	typeof __NULL3D_URL_SWITCHES__ === 'undefined' ? dev : __NULL3D_URL_SWITCHES__;
const switches = new URLSearchParams((urlSwitches && globalThis.location?.search) || '');

const cores =
	globalThis.crossOriginIsolated === true &&
	typeof SharedArrayBuffer === 'function' &&
	switches.get('threads') !== 'off'
		? {
				webgpu: new URL('../../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url),
				webgl2: new URL('../../dist/wasm/threaded/null3d_bg-webgl2.wasm', import.meta.url),
			}
		: {
				webgpu: new URL('../../dist/wasm/single/null3d_bg-webgpu.wasm', import.meta.url),
				webgl2: new URL('../../dist/wasm/single/null3d_bg-webgl2.wasm', import.meta.url),
			};
/** Starts the download of the core for the GPU path that the browser's adapter promises. */
function startCore() {
	const gpu = switches.get('gpu') === 'webgl2' ? undefined : globalThis.navigator?.gpu;
	const url = Promise.resolve(gpu?.requestAdapter({ featureLevel: 'compatibility' }))
		.catch(() => null)
		.then((adapter) => (adapter ? cores.webgpu : cores.webgl2).href);
	const stop = new AbortController();
	const response = url.then((href) => fetch(href, { signal: stop.signal }));
	// A failed download surfaces when the loader takes the response, not as an unhandled rejection.
	response.catch(() => {});
	return { url, response, stop };
}

// The loader leaves the slot in place once it has looked there, so a script that runs after the
// engine started downloads no second core.
if (!(SLOT in globalThis)) (globalThis as Record<symbol, unknown>)[SLOT] = startCore();
