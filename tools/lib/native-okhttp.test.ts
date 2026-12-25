import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { dexHasOkhttp, OKHTTP_NOTICE_NAME, OKHTTP_NOTICES } from './native-okhttp';

describe('the OkHttp package checks', () => {
	test('finds OkHttp classes in a dex, not a reference from NativeNetwork', () => {
		expect(dexHasOkhttp(Buffer.from('...Lokhttp3/internal/platform/AndroidPlatform;...'))).toBe(
			true,
		);
		expect(dexHasOkhttp(Buffer.from('...Lokhttp3/OkHttpClient;...'))).toBe(false);
	});

	test('names the notices that an app with OkHttp carries', () => {
		expect(OKHTTP_NOTICE_NAME).toBe('OKHTTP-NOTICES.txt');
		expect(existsSync(OKHTTP_NOTICES)).toBe(true);
	});
});
