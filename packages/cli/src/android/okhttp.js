// The OkHttp notices that an Android app needs when its build packages OkHttp. The offline app
// template carries neither OkHttp nor these notices; build android copies them into the app's
// generated assets only when android/app/build.gradle names OkHttp.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The OkHttp notice file that this package ships. */
export const OKHTTP_NOTICES = fileURLToPath(new URL('./OKHTTP-NOTICES.txt', import.meta.url));

/** The asset name that an app carries when it packages OkHttp. */
export const OKHTTP_NOTICE_FILE = basename(OKHTTP_NOTICES);

/**
 * True when the app's Gradle build names OkHttp, so its package carries OkHttp.
 *
 * @param {string} text
 */
export function gradleUsesOkhttp(text) {
	return /okhttp/i.test(text);
}

/**
 * Copies the OkHttp notices into an app's generated assets when its Gradle build names OkHttp.
 *
 * @param {{ app: string, assets: string }} paths
 */
export function stageOkhttpNotices({ app, assets }) {
	const text = readFileSync(join(app, 'build.gradle'), 'utf8');
	if (!gradleUsesOkhttp(text)) return false;
	mkdirSync(assets, { recursive: true });
	copyFileSync(OKHTTP_NOTICES, join(assets, OKHTTP_NOTICE_FILE));
	return true;
}
