import { defineConfig } from '@playwright/test';
import { LOAD_PAGES_SWITCH } from '../tests/lib/load-server.ts';
import { PREVIEW_PORT, REPO_ROOT } from '../tests/lib/server.ts';
import browserTests, { DEV_SERVER } from '../tests/playwright.config.ts';

/** Where the build goes, from the repository's root, as the benchmark tools build it. */
const BUILD = 'target/bench-pages';

// The browser tests' setup (the Chrome channel on a Mac, SwiftShader flags on CI), pointed at the
// production build of the benchmark pages, which every benchmark run measures. The build is fresh
// on every run, so the tests never serve stale files. The dev server also runs: the parity tests
// draw null3D's side on the image test page, which loads its sketch by address. Playwright's own
// output goes under target/, where the lint and format check does not look; the hold frames go to
// test-results/bench/.
export default defineConfig({
	...browserTests,
	testDir: 'tests',
	outputDir: '../target/playwright-bench',
	timeout: 120_000,
	// The pages' and the visual tests measure frames, so each file's tests run in order unless the
	// file says otherwise.
	fullyParallel: false,
	use: { ...browserTests.use, baseURL: `http://localhost:${PREVIEW_PORT}/bench/pages/` },
	webServer: [
		DEV_SERVER,
		{
			// The pages build first, unless an earlier step built them, as CI's load pages job does.
			command: `${process.env[LOAD_PAGES_SWITCH] === 'prebuilt' ? '' : `bunx vite build --config bench/vite.pages.config.ts --outDir ${BUILD} && `}bunx vite preview --outDir ${BUILD} --port ${PREVIEW_PORT} --strictPort`,
			cwd: REPO_ROOT,
			url: `http://localhost:${PREVIEW_PORT}/bench/pages/index.html`,
			// The preview serves this machine's loopback only, which is a secure origin already, and
			// CI has no local certificate, so it opts out of the HTTPS default explicitly.
			env: { NULL3D_HTTPS: '0' },
			reuseExistingServer: false,
			// The first build on a machine builds S6's city files and optimizes them, which takes
			// about four minutes on a Mac; later builds take them from the caches.
			timeout: 600_000,
		},
	],
});
