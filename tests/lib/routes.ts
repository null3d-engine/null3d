// Request routes that a test ends by letting the requests pass, never by unrouting them.
//
// Unrouting a page's last route turns request interception off in every protocol session of the
// page, each worker's too, and waits for every answer with no time limit. A worker that the
// engine's stop has just ended can miss that command: Chrome drops it while the worker's session
// closes, and Playwright does not fail it when the session then detaches. The test then waits for
// its whole time limit after the page has finished. So a route here stays in place for the rest of
// the test, and ending it only makes it pass each request on as it is.

import type { BrowserContext, Page, Request, Route } from '@playwright/test';

/** How many times each browser context has ended its routes. */
const endings = new WeakMap<BrowserContext, number>();

function contextOf(target: Page | BrowserContext): BrowserContext {
	return 'context' in target ? target.context() : target;
}

/**
 * Routes the requests that match `url` through `handler`, on a page or on its whole context, until
 * `endRoutes` ends the routes of that context. After that, the route passes each request on as it
 * is, and ignores the errors of a handler call that was still running: the page may still load
 * files, and those whose page has closed fail.
 */
export async function routeUntilEnded(
	target: Page | BrowserContext,
	url: string | RegExp,
	handler: (route: Route, request: Request) => unknown,
): Promise<void> {
	const context = contextOf(target);
	const ending = endings.get(context) ?? 0;
	const ended = () => (endings.get(context) ?? 0) !== ending;
	await target.route(url, async (route, request) => {
		if (ended()) return route.fallback().catch(() => undefined);
		try {
			await handler(route, request);
		} catch (error) {
			if (!ended()) throw error;
		}
	});
}

/**
 * Ends every route that `routeUntilEnded` set on the context of `target` so far. Routes set later
 * work until the next end.
 */
export function endRoutes(target: Page | BrowserContext): void {
	const context = contextOf(target);
	endings.set(context, (endings.get(context) ?? 0) + 1);
}
