// What every Android build of the native HTTP client packages: the OkHttp archive and its
// transitive libraries, with the notices and licence texts that every app carries.
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');

/** The licences of OkHttp, Okio, the Kotlin standard library and their notices. */
export const OKHTTP_NOTICES = join(ROOT, 'native/third_party/okhttp/OKHTTP-NOTICES.txt');
