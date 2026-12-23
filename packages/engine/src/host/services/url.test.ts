import { afterEach, describe, expect, test } from 'bun:test';
import { setModuleAddress } from '../module-address.ts';
import {
	importMetaUrl as nativeImportMetaUrl,
	isUrl as nativeIsUrl,
	locationHref as nativeLocationHref,
	locationSearch as nativeLocationSearch,
	pageOrigin as nativePageOrigin,
	urlSearchParams as nativeSearchParams,
	url as nativeUrl,
} from './url.native.ts';
import {
	importMetaUrl as webImportMetaUrl,
	isUrl as webIsUrl,
	locationHref as webLocationHref,
	locationSearch as webLocationSearch,
	pageOrigin as webPageOrigin,
	urlSearchParams as webSearchParams,
	url as webUrl,
} from './url.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const PREVIOUS_START_OPTIONS = GLOBALS.__null3dStartOptions;
const PREVIOUS_IMPORT_META_URL = GLOBALS.__null3dImportMetaUrl;
const PREVIOUS_MODULE_URL = GLOBALS.__null3dModuleUrl;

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
	if (PREVIOUS_START_OPTIONS === undefined) Reflect.deleteProperty(GLOBALS, '__null3dStartOptions');
	else GLOBALS.__null3dStartOptions = PREVIOUS_START_OPTIONS;
	if (PREVIOUS_IMPORT_META_URL === undefined)
		Reflect.deleteProperty(GLOBALS, '__null3dImportMetaUrl');
	else GLOBALS.__null3dImportMetaUrl = PREVIOUS_IMPORT_META_URL;
	if (PREVIOUS_MODULE_URL === undefined) Reflect.deleteProperty(GLOBALS, '__null3dModuleUrl');
	else GLOBALS.__null3dModuleUrl = PREVIOUS_MODULE_URL;
});

describe('url host service', () => {
	test('reads location search and page origin', () => {
		const globals = globalThis as unknown as Record<string, unknown>;
		const savedLocation = Object.getOwnPropertyDescriptor(globals, 'location');
		const savedOrigin = Object.getOwnPropertyDescriptor(globals, 'origin');
		try {
			Object.defineProperty(globals, 'location', {
				value: { search: '?gpu=webgl2', href: 'https://example.com/app/?gpu=webgl2' },
				writable: true,
				configurable: true,
			});
			Object.defineProperty(globals, 'origin', {
				value: 'https://example.com',
				writable: true,
				configurable: true,
			});
			expect(webLocationSearch()).toBe('?gpu=webgl2');
			expect(nativeLocationSearch()).toBe('?gpu=webgl2');
			expect(webPageOrigin()).toBe('https://example.com');
			expect(nativePageOrigin()).toBe('https://example.com');
			Reflect.deleteProperty(globals, 'origin');
			withHooks(
				{ deviceFacts: () => ({ locationHref: 'https://appassets.androidplatform.net/a?x=1#h' }) },
				() => {
					expect(nativePageOrigin()).toBe('https://appassets.androidplatform.net');
				},
			);
		} finally {
			if (savedLocation === undefined) Reflect.deleteProperty(globals, 'location');
			else Object.defineProperty(globals, 'location', savedLocation);
			if (savedOrigin === undefined) Reflect.deleteProperty(globals, 'origin');
			else Object.defineProperty(globals, 'origin', savedOrigin);
		}
	});

	test('parses with the browser URL on the web side', () => {
		expect(webUrl('a b', 'https://example.com/dir/page').href).toBe(
			'https://example.com/dir/a%20b',
		);
		expect(webUrl('https://example.com/a').hostname).toBe('example.com');
		expect(() => webUrl('https://example.com:bad/p')).toThrow(TypeError);
		expect(typeof webLocationHref()).toBe('string');
		expect(typeof webImportMetaUrl()).toBe('string');
	});

	test('builds search parameters with the browser and native implementations', () => {
		for (const make of [webSearchParams, nativeSearchParams]) {
			const params = make('?a=1&a=2&b=hi+there');
			expect(params.get('a')).toBe('1');
			expect(params.getAll('a')).toEqual(['1', '2']);
			expect(params.get('b')).toBe('hi there');
			params.append('c', '!');
			expect(params.toString()).toBe('a=1&a=2&b=hi+there&c=%21');
			expect(make().toString()).toBe('');
			expect(make([['k', 'v']]).get('k')).toBe('v');
			expect(make({ k: 'v' }).get('k')).toBe('v');
		}
	});

	test('recognizes URL objects on each side', () => {
		expect(webIsUrl(new URL('https://example.com/a'))).toBe(true);
		expect(webIsUrl('https://example.com/a')).toBe(false);
		expect(nativeIsUrl(nativeUrl('https://example.com/a'))).toBe(true);
		expect(nativeIsUrl('https://example.com/a')).toBe(false);
	});

	test('uses the published sketch address when one is set', () => {
		const globals = globalThis as unknown as Record<string, unknown>;
		try {
			setModuleAddress('https://example.com/sketch.js?mood=Night');
			expect(webImportMetaUrl()).toBe('https://example.com/sketch.js?mood=Night');
			setModuleAddress('https://example.com/other.js?grown');
			expect(nativeImportMetaUrl()).toBe('https://example.com/other.js?grown');
		} finally {
			delete globals.__null3dModuleUrl;
		}
	});

	test('parses and reads the app address from native hooks', () => {
		const facts = { locationHref: 'https://appassets.androidplatform.net/app/index.html' };
		const globals = globalThis as unknown as Record<string, unknown>;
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
				expect(nativeImportMetaUrl()).toBe(facts.locationHref);
				globals.__null3dImportMetaUrl =
					'https://appassets.androidplatform.net/sketch.js?mood=Night';
				expect(nativeImportMetaUrl()).toBe(
					'https://appassets.androidplatform.net/sketch.js?mood=Night',
				);
				delete globals.__null3dImportMetaUrl;
				globals.__null3dStartOptions = '?mood=Night';
				expect(nativeImportMetaUrl()).toBe(
					'https://appassets.androidplatform.net/app/index.html?mood=Night',
				);
				expect(nativeLocationSearch()).toBe('?mood=Night');
				globals.__null3dStartOptions = 'preset=low&hold=3';
				expect(nativeLocationSearch()).toBe('?preset=low&hold=3');
				facts.locationHref = 'https://appassets.androidplatform.net/app/index.html?gpu=webgl2';
				expect(nativeLocationSearch()).toBe('?gpu=webgl2&preset=low&hold=3');
				// The page address's own value comes first, so its switches win over a start option.
				facts.locationHref = 'https://appassets.androidplatform.net/app/index.html?hold=1';
				globals.__null3dStartOptions = 'hold=3&preset=low';
				expect(nativeLocationSearch()).toBe('?hold=1&hold=3&preset=low');
				expect(nativeSearchParams(nativeLocationSearch()).get('hold')).toBe('1');
				expect(nativeSearchParams(nativeLocationSearch()).get('preset')).toBe('low');
				delete globals.__null3dStartOptions;
				expect(nativeLocationSearch()).toBe('?hold=1');
				facts.locationHref = 'https://appassets.androidplatform.net/app/index.html';
				globals.__null3dStartOptions = '?';
				expect(nativeLocationSearch()).toBe('');
				delete globals.__null3dStartOptions;
				expect(nativeLocationSearch()).toBe('');
			},
		);
		Reflect.deleteProperty(GLOBALS, '__null3dHost');
		expect(nativeUrl('https://example.com/a').hostname).toBe('example.com');
		expect(() => nativeLocationHref()).toThrow(/hooks/);
	});
});
