import { afterEach, describe, expect, test } from 'bun:test';
import { locationHref as nativeLocationHref, url as nativeUrl } from './url.native.ts';
import { locationHref as webLocationHref, url as webUrl } from './url.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

function withHooks<T>(hooks: unknown, run: () => T): T {
	GLOBALS.__null3dHost = hooks;
	try {
		return run();
	} finally {
		if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
		else GLOBALS.__null3dHost = PREVIOUS_HOST;
	}
}

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

describe('url host service', () => {
	test('parses with the browser URL on the web side', () => {
		expect(webUrl('a b', 'https://example.com/dir/page').href).toBe(
			'https://example.com/dir/a%20b',
		);
		expect(webUrl('https://example.com/a').hostname).toBe('example.com');
		expect(() => webUrl('https://example.com:bad/p')).toThrow(TypeError);
		expect(typeof webLocationHref()).toBe('string');
	});

	test('parses and reads the app address from native hooks', () => {
		const facts = { locationHref: 'https://appassets.androidplatform.net/app/index.html' };
		withHooks(
			{
				deviceFacts: () => facts,
			},
			() => {
				expect(nativeUrl('a b', 'https://example.com/dir/page').href).toBe(
					'https://example.com/dir/a%20b',
				);
				expect(nativeUrl('https://example.com/a').hostname).toBe('example.com');
				expect(() => nativeUrl('https://example.com:bad/p')).toThrow(TypeError);
				expect(nativeLocationHref()).toBe(facts.locationHref);
			},
		);
		Reflect.deleteProperty(GLOBALS, '__null3dHost');
		expect(nativeUrl('https://example.com/a').hostname).toBe('example.com');
		expect(() => nativeLocationHref()).toThrow(/hooks/);
	});
});
