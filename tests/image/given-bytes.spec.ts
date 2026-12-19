// A browser's answers for the bytes that a page gives to a Blob, a Response or an image and then
// changes or gives away. The native page's unit test holds the app's own classes to the same table.
import { expect, test } from '@playwright/test';
import { GIVEN_BYTES_READ, readGivenBytes } from '../lib/given-bytes.ts';

test('an object made from bytes keeps them when the page changes or gives away the buffer', async ({
	page,
}) => {
	await page.goto('index.html');
	await page.evaluate(async () => {
		const service = '/packages/engine/src/host/services/blob.ts';
		const { createBlob } = await import(service);
		Object.assign(globalThis, { createBlob });
	});
	expect(await page.evaluate(readGivenBytes, undefined)).toEqual(GIVEN_BYTES_READ);
});
