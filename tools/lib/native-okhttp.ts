// What an Android app that packages OkHttp carries: the OkHttp archive and its transitive
// libraries, with the notices and licence texts. An app that stays offline packages neither OkHttp
// nor these notices; the library compiles against OkHttp as an optional client.
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');

/** The licences of OkHttp, Okio, the Kotlin standard library and their notices. */
export const OKHTTP_NOTICES = join(ROOT, 'native/third_party/okhttp/OKHTTP-NOTICES.txt');

/** The asset name that an app carries when it packages OkHttp. */
export const OKHTTP_NOTICE_NAME = 'OKHTTP-NOTICES.txt';

/** A class descriptor that appears in a dex only when OkHttp's classes themselves are packaged. */
const OKHTTP_DEX_MARKER = Buffer.from('Lokhttp3/internal/platform/AndroidPlatform;');

/** True when a dex file packages OkHttp's classes, not only references from NativeNetwork. */
export function dexHasOkhttp(dex: Uint8Array): boolean {
	return Buffer.from(dex.buffer, dex.byteOffset, dex.byteLength).includes(OKHTTP_DEX_MARKER);
}
