// The REST calls of BrowserStack that the runner makes: upload an app to App Automate, read the
// account's plan and its real devices, read a session and its logs, find a session by build, and
// mark a session passed or failed. Every error text passes through the account's redactor.

import { refusePrivateData } from '../../../../tools/lib/private-data.ts';
import { authHeaders, makeRedactor } from './credentials.mjs';
import { sleep } from './util.mjs';

export const API_BASE = 'https://api-cloud.browserstack.com/app-automate';
export const AUTOMATE_API_BASE = 'https://api.browserstack.com/automate';
export const HUB_URL = 'https://hub-cloud.browserstack.com/wd/hub';
export const PROJECT_NAME = 'null3D H2';

const CALL_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;
const LOG_TIMEOUT_MS = 120_000;

/** An error that BrowserStack's API answered with, with the HTTP status when it had one. */
export class ApiError extends Error {
	constructor(message, status) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
	}
}

const redactOf = (credentials, redact) => redact ?? makeRedactor(credentials);

/** Reads a JSON answer from the App Automate API, or throws a redacted error. */
async function call(credentials, method, path, options = {}) {
	const { body, fetchFn = fetch, redact, timeoutMs = CALL_TIMEOUT_MS } = options;
	const clean = redactOf(credentials, redact);
	let response;
	let text;
	try {
		response = await fetchFn(`${API_BASE}${path}`, {
			method,
			headers: { 'content-type': 'application/json', ...authHeaders(credentials) },
			...(body !== undefined && { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(timeoutMs),
		});
		text = await response.text();
	} catch (error) {
		throw new ApiError(clean(`BrowserStack's API did not answer ${path}: ${error.message}`));
	}
	if (response.status === 401)
		throw new ApiError(
			'BrowserStack refused the credentials: check BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY, or ~/.browserstack-user and ~/.browserstack',
			401,
		);
	if (!response.ok)
		throw new ApiError(
			clean(`BrowserStack's API answered ${path} with ${response.status}: ${text.slice(0, 300)}`),
			response.status,
		);
	if (text.trim() === '') return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/**
 * Uploads an app file and returns its bs:// URL. A network fault or a server fault is tried
 * again twice; a refused credential or a bad file is not. An app that holds private data of this
 * computer is not sent.
 */
export async function uploadApp(credentials, fileName, buffer, options = {}) {
	const { customId, fetchFn = fetch, redact } = options;
	refusePrivateData(fileName, buffer);
	const clean = redactOf(credentials, redact);
	let lastError;
	for (let attempt = 1; attempt <= 3; attempt++) {
		let response;
		let text;
		try {
			const form = new FormData();
			form.set('file', new Blob([buffer]), fileName);
			if (customId) form.set('custom_id', customId);
			response = await fetchFn(`${API_BASE}/upload`, {
				method: 'POST',
				headers: authHeaders(credentials),
				body: form,
				signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
			});
			text = await response.text();
		} catch (error) {
			lastError = new ApiError(clean(`the app upload did not answer: ${error.message}`));
		}
		if (response) {
			if (response.status === 401)
				throw new ApiError(
					'BrowserStack refused the credentials: check BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY, or ~/.browserstack-user and ~/.browserstack',
					401,
				);
			if (response.ok) {
				const answer = JSON.parse(text);
				if (typeof answer.app_url !== 'string')
					throw new ApiError(clean('the app upload answered without an app URL'));
				return { appUrl: answer.app_url, customId: answer.custom_id ?? customId ?? null };
			}
			lastError = new ApiError(
				clean(`the app upload failed with ${response.status}: ${text.slice(0, 300)}`),
				response.status,
			);
			const retry = response.status === 429 || response.status >= 500;
			if (!retry) throw lastError;
		}
		if (attempt < 3) await sleep(2_000 * attempt);
	}
	throw lastError;
}

/** The account's Automate plan, which holds the parallel session limit. */
export async function fetchPlan(credentials, options = {}) {
	return call(credentials, 'GET', '/plan.json', options);
}

/** The real devices that App Automate offers, as its devices list names them. */
export async function fetchDevices(credentials, options = {}) {
	return call(credentials, 'GET', '/devices.json', options);
}

/** The browsers that Automate offers on real phones and desktops. */
export async function fetchBrowsers(credentials, options = {}) {
	const { fetchFn = fetch, redact } = options;
	const clean = redactOf(credentials, redact);
	let response;
	let text;
	try {
		response = await fetchFn(`${AUTOMATE_API_BASE}/browsers.json`, {
			headers: authHeaders(credentials),
			signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
		});
		text = await response.text();
	} catch (error) {
		throw new ApiError(clean(`BrowserStack's API did not answer /browsers.json: ${error.message}`));
	}
	if (response.status === 401)
		throw new ApiError('BrowserStack refused the credentials for /browsers.json', 401);
	if (!response.ok)
		throw new ApiError(
			clean(`BrowserStack's API answered /browsers.json with ${response.status}`),
			response.status,
		);
	return JSON.parse(text);
}

/** The details of a session, which hold its device and its log URLs. */
export async function fetchSession(credentials, sessionId, options = {}) {
	const answer = await call(
		credentials,
		'GET',
		`/sessions/${encodeURIComponent(sessionId)}.json`,
		options,
	);
	return answer?.automation_session ?? answer;
}

/**
 * Finds a session by the build and session names that the runner gave it. This finds the
 * session on a different identifier than the WebDriver session ID names.
 */
export async function findSessionByBuild(credentials, options) {
	const { buildName, sessionName, device, fetchFn = fetch, redact } = options;
	const clean = redactOf(credentials, redact);
	const callOptions = { fetchFn, redact: clean };
	const builds = await call(credentials, 'GET', '/builds.json', callOptions);
	const build = (builds ?? [])
		.map((entry) => entry.automation_build)
		.find((entry) => entry?.name === buildName);
	if (!build) return undefined;
	const sessions = await call(
		credentials,
		'GET',
		`/builds/${encodeURIComponent(build.hashed_id)}/sessions.json`,
		callOptions,
	);
	const matches = (sessions ?? [])
		.map((entry) => entry.automation_session)
		.filter((session) => session?.device === device && session?.name === sessionName);
	return matches.at(-1);
}

/** The URL of one of a session's logs, from its details or from its build and session IDs. */
export function sessionLogUrl(details, kind) {
	if (!details) return undefined;
	if (kind === 'devicelogs' && details.device_logs_url) return details.device_logs_url;
	if (kind === 'appiumlogs' && details.appium_logs_url) return details.appium_logs_url;
	if (details.build_hashed_id && details.hashed_id)
		return `${API_BASE}/builds/${details.build_hashed_id}/sessions/${details.hashed_id}/${kind}`;
	return undefined;
}

/**
 * Reads a text log from an absolute URL. A missing log can be a few seconds late, so a 404, a
 * 202 or a server fault is tried again; a refused credential is not.
 */
async function fetchLogText(credentials, url, options) {
	const { fetchFn = fetch, redact, attempts = 20, gapMs = 3_000 } = options;
	const clean = redactOf(credentials, redact);
	let lastError;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		let response;
		let text;
		try {
			response = await fetchFn(url, {
				headers: authHeaders(credentials),
				signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
			});
			text = await response.text();
		} catch (error) {
			lastError = new ApiError(clean(`the log did not answer: ${error.message}`));
		}
		if (response) {
			if (response.status === 401)
				throw new ApiError('BrowserStack refused the credentials for a session log', 401);
			if (response.ok && text.trim() !== '') return text;
			lastError = new ApiError(
				clean(`the log answered with ${response.status} and ${text.length} bytes`),
				response.status,
			);
			const retry =
				response.status === 202 ||
				response.status === 404 ||
				response.status === 429 ||
				response.status >= 500;
			if (!retry && !(response.ok && text.trim() === '')) throw lastError;
		}
		if (attempt < attempts) await sleep(gapMs);
	}
	throw lastError;
}

/** Reads a session's device log, which holds the app's own output. */
export async function fetchDeviceLog(credentials, details, options = {}) {
	const url = sessionLogUrl(details, 'devicelogs');
	if (!url) throw new ApiError('the session details name no device log URL');
	return fetchLogText(credentials, url, options);
}

/** Reads a session's Appium server log. */
export async function fetchAppiumLog(credentials, details, options = {}) {
	const url = sessionLogUrl(details, 'appiumlogs');
	if (!url) throw new ApiError('the session details name no Appium log URL');
	return fetchLogText(credentials, url, options);
}

/** Marks a session passed or failed on the dashboard, with a reason. */
export async function markSession(credentials, sessionId, passed, reason, options = {}) {
	await call(credentials, 'PUT', `/sessions/${encodeURIComponent(sessionId)}.json`, {
		...options,
		body: { status: passed ? 'passed' : 'failed', reason: String(reason).slice(0, 255) },
	});
}
