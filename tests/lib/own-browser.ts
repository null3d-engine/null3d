// A test that draws in a browser of its own, for a page whose drawing outlives it on a software GPU.
import { test } from '@playwright/test';

/**
 * A test whose page opens in a browser of its own, which is killed when the test ends. A closed page
 * with heavy work, such as a benchmark of the city or a three.js scene that rebuilds its shaders, can
 * leave SwiftShader busy for minutes, and the browser that drew it serves the next test slowly until
 * SwiftShader is done. Killing the browser ends that work, so the next test starts at once.
 */
export const testInOwnBrowser = test.extend({
	context: async ({ playwright, launchOptions, baseURL }, use) => {
		const server = await playwright.chromium.launchServer(launchOptions);
		try {
			const browser = await playwright.chromium.connect(server.wsEndpoint());
			await use(await browser.newContext({ baseURL }));
		} finally {
			await server.kill();
		}
	},
});
