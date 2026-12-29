import { join } from 'node:path';
import { defineConfig, type Plugin, searchForWorkspaceRoot, type UserConfig } from 'vite';
import { cityServer } from './bench/lib/city-files.ts';
import { desertServer } from './bench/lib/desert-files.ts';
import null3d from './packages/vite-plugin/src/index.ts';
import { loadServer } from './tests/lib/load-server.ts';
import { RUNS_DIR, reportCollector } from './tests/lib/report-collector.ts';
import { requestLog } from './tests/lib/request-log.ts';
import { checkoutServer, HTTP_PORT, HTTPS_PORT } from './tests/lib/server.ts';
import { splatStreamServer } from './tests/lib/splat-stream.ts';
import { coreSourcesServer } from './tools/lib/core-sources.ts';
import {
	DEV_CERT_DIR,
	requireDevCertificate,
	servesHttp2,
	servesHttps,
} from './tools/lib/dev-https.ts';
import { generatedModulesWithoutMaps } from './tools/lib/generated-modules.ts';
import { sampleEnvironmentsServer } from './tools/lib/sample-environments.ts';
import { sampleTexturesServer } from './tools/lib/sample-textures.ts';
import { samplesServer } from './tools/lib/samples.ts';
import { ensureShaderModules, refuseStaleCompiler } from './tools/lib/shader-modules.ts';
import { sourceResolve } from './tools/lib/source-condition.ts';
import { watchIgnored } from './tools/lib/watch-ignored.ts';

// One dev server for every browser page in the repository: the test pages under tests/pages, the
// benchmark pages under bench/pages and the demos under examples, with the isolation headers.
// The server serves HTTPS by default, because a secure origin is what makes WebGPU, and so the High
// and Ultra presets, available; a demo served over plain HTTP on a network address silently falls
// back to WebGL2 at Medium. Both schemes bind every interface, so a demo is reachable from outside
// this machine as well as from a phone over USB, whose forwarding rule reaches the loopback that
// such a server also answers. NULL3D_HTTPS=0 opts out, for a server that only this machine reaches
// over the loopback, which is a secure origin already.
// The dev server and `vite preview` also serve the startup build of the engine test page, one
// address prefix per load, and the pinned sample content under /samples/ from the shared cache,
// with the environment maps of its HDR files under /sample-environments/ and the KTX2 files of its
// images under /sample-textures/, S6's model files, built from the sample content's city
// layout, to modules that import them, and the desert benchmark's model files under /bench-desert/
// once a run has built them. The null3D plugin compresses the answers to every request that does
// not come from this computer's loopback, such as a phone's over the network or a cloud device's
// through BrowserStack Local's tunnel. The dev server gives the engine the stamp of the core's Rust
// sources, so a page whose WebAssembly core is older than the checkout fails with E1402. It also
// names the checkout it serves, so a test run that finds it on its port refuses another checkout's.

/**
 * Files the server refuses, besides Vite's defaults: private notes, build output and agent state
 * inside this repository. The patterns are anchored at the repository, so a checkout that itself
 * lives inside such a folder still serves its pages.
 */
const DENIED = [
	'.env',
	'.env.*',
	'*.{crt,pem}',
	'**/.git/**',
	...['.dev', '.internal', 'target', '.claude'].map(
		(folder) => `${import.meta.dirname}/${folder}/**`,
	),
];

/**
 * The test page that a production build holds: the engine test page, or the page that
 * NULL3D_BUILD_PAGE names. Each page builds on its own, so no other page shares a file with the
 * engine test page or changes what the startup benchmark downloads. Another page's build adds its
 * files to the engine test page's build, with its assets in a folder of their own.
 */
const builtPage = process.env.NULL3D_BUILD_PAGE || 'engine';
const enginePage = builtPage === 'engine';

/** Sends the server's bare address to the list of test pages. */
const indexRedirect: Plugin = {
	name: 'null3d-index-redirect',
	configureServer(server) {
		server.middlewares.use((req, res, next) => {
			if (req.url !== '/') return next();
			res.statusCode = 302;
			res.setHeader('Location', '/tests/pages/');
			res.end();
		});
	},
};

/** The dev server's config, with HTTPS on when the command that serves pages asks for it. */
function devConfig(https: boolean): UserConfig {
	return {
		root: import.meta.dirname,
		// The HTTP and HTTPS servers can run at once, so each keeps its own prebundled dependencies.
		cacheDir: https ? 'node_modules/.vite-https' : 'node_modules/.vite',
		plugins: [
			// NULL3D_REQUEST_LOG=1 logs each answer into the runs folder, ahead of every other step.
			...(process.env.NULL3D_REQUEST_LOG === '1'
				? [requestLog(join(RUNS_DIR, `requests-${https ? HTTPS_PORT : HTTP_PORT}.log`))]
				: []),
			null3d({
				https,
				http2: servesHttp2(),
				certDir: DEV_CERT_DIR,
				urlSwitches: true,
				shaders: {
					modules: ['examples/lib/map-frame.wgsl', 'examples/showcase/creek/ripple-light.wgsl'],
				},
			}),
			reportCollector(),
			loadServer(),
			samplesServer(import.meta.dirname),
			sampleEnvironmentsServer(import.meta.dirname),
			sampleTexturesServer(import.meta.dirname),
			coreSourcesServer(import.meta.dirname),
			cityServer(import.meta.dirname),
			desertServer(import.meta.dirname),
			splatStreamServer(),
			checkoutServer(import.meta.dirname),
			indexRedirect,
			generatedModulesWithoutMaps(),
		],
		// The pages take the packages' source, not the files that their pack step builds.
		resolve: sourceResolve,
		server: {
			// Both servers bind every interface, so a demo is reachable from outside this machine. A phone
			// over USB reaches the loopback, which such a server answers too.
			host: true,
			// A test run's server pushes no reload: a run in this shared checkout can last twenty
			// minutes, and another session's edit would reload the page under it, detaching every
			// element a test is about to click and leaving the canvas at its default size. The pages
			// still get the files as they are when they load, which is all a test compares.
			...(process.env.NULL3D_HMR === '0' ? { hmr: false } : {}),
			// NULL3D_BROWSER_CACHE=0 tells the browser to keep no copy of the files that Vite serves, the
			// real-browser runner's choice. Several threads of a page import the same module at once.
			// Firefox then downloads it once, and gives the others its kept copy once the server says
			// that the file has not changed. In Firefox on Linux, just after pages that pushed large modules
			// through its cache, a thread can then fail to load its files or read a module without its
			// exports (.dev/image-tests.md, "Modules that reach Firefox broken"). With no copy kept,
			// each import downloads the module in full, and no module passes through the cache. The
			// routes that plugins answer themselves set their own headers.
			...(process.env.NULL3D_BROWSER_CACHE === '0'
				? { headers: { 'Cache-Control': 'no-store' } }
				: {}),
			port: https ? HTTPS_PORT : HTTP_PORT,
			strictPort: true,
			fs: { strict: true, allow: [searchForWorkspaceRoot(import.meta.dirname)], deny: DENIED },
			watch: {
				ignored: watchIgnored(import.meta.dirname),
			},
		},
		// The scan for dependencies to prebundle starts at the pages, and it does not follow a page into
		// its workers. The comparisons' three.js workers and the demos' sketches, which the sketch
		// worker imports, are entries of their own, so the scan finds their imports before any page
		// loads. A dependency found later makes the dev server bundle again and reload every open
		// page, the pages of other tests among them.
		optimizeDeps: {
			entries: [
				'tests/pages/**/*.html',
				'bench/pages/**/*.html',
				'examples/**/*.html',
				'examples/compare/*/three.ts',
				'examples/*/sketch.ts',
			],
		},
		// The production builds of the test pages, which the production browser tests serve.
		build: {
			outDir: 'target/production-pages',
			emptyOutDir: enginePage,
			assetsDir: enginePage ? 'assets' : `assets/${builtPage}`,
			rollupOptions: {
				input: { [builtPage]: `${import.meta.dirname}/tests/pages/${builtPage}.html` },
			},
		},
	};
}

export default defineConfig(({ command, isPreview }) => {
	const https = servesHttps(command);
	if (https) requireDevCertificate(import.meta.dirname);
	// The pages import the shader modules, which git does not keep. `vite preview` serves builds
	// that already hold them, so it runs without the Rust toolchain that builds them. The plugin's
	// shader compiler, which builds the pages' custom materials, must come from the same shaders.
	if (!isPreview) {
		ensureShaderModules(import.meta.dirname);
		refuseStaleCompiler(import.meta.dirname);
	}
	return devConfig(https);
});
