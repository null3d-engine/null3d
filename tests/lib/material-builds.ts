// How a test fails the downloads of a custom material's builds.
import type { Page, Route } from '@playwright/test';
import { WORDS_PATH } from '../../packages/vite-plugin/src/word-builds.ts';

/** A set of builds in a file of its own, as a built page and a page with sets of builds hold them. */
const SET_FILES = /\/material-(wgsl|glsl)-\d+-[0-9a-f]+/;

/**
 * Fails each request of `page` and its workers for the builds of a custom material, through `fail`:
 * the files of a build, and the requests that the dev server answers with the builds that a frame
 * needs.
 */
export async function failMaterialBuilds(
	page: Page,
	fail: (route: Route) => Promise<void> = (route) => route.abort(),
): Promise<void> {
	await page.context().route(
		({ pathname }) => SET_FILES.test(pathname) || pathname.endsWith(`/${WORDS_PATH}`),
		(route) => fail(route),
	);
}
