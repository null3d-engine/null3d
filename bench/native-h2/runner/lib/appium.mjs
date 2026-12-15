// A small Appium client for the commands that the runner sends to a cloud session: start a
// session, load a page, read the screen, read a log, take a screenshot and end the session. A
// request never throws with its body, so a capability secret stays out of a log.

/** An error that an Appium server answered with, such as `invalid session id`. */
export class AppiumError extends Error {
	constructor(code, message) {
		super(message);
		this.name = 'AppiumError';
		this.code = code;
	}
}

const COMMAND_TIMEOUT_MS = 120_000;
const NEW_SESSION_TIMEOUT_MS = 10 * 60_000;
const SCREEN_TIMEOUT_MS = 45_000;

/**
 * A client for the Appium server at `hub` that sends `headers` with each request. `redact`
 * cleans each error's text before it leaves the client.
 */
export function appiumClient(hub, headers, options = {}) {
	const { fetchFn = fetch, redact = (text) => String(text) } = options;
	const call = async (method, path, body, timeoutMs = COMMAND_TIMEOUT_MS) => {
		let response;
		let text;
		try {
			response = await fetchFn(`${hub}${path}`, {
				method,
				headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
				...(body !== undefined && { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(timeoutMs),
			});
			text = await response.text();
		} catch (error) {
			throw new AppiumError('no answer', redact(`${method} ${path}: ${error.message}`));
		}
		let value;
		try {
			value = JSON.parse(text).value;
		} catch {
			value = undefined;
		}
		const failure = value;
		if (!response.ok || (failure && typeof failure.error === 'string')) {
			const code =
				failure && typeof failure.error === 'string' ? failure.error : `http ${response.status}`;
			const message =
				failure && typeof failure.message === 'string' ? failure.message : text.slice(0, 400);
			throw new AppiumError(code, redact(`${method} ${path}: ${code}: ${message}`));
		}
		return value;
	};
	const sessionPath = (session) => `/session/${encodeURIComponent(session)}`;
	return {
		async newSession(capabilities) {
			const value = await call(
				'POST',
				'/session',
				{ capabilities: { alwaysMatch: capabilities } },
				NEW_SESSION_TIMEOUT_MS,
			);
			if (typeof value?.sessionId !== 'string')
				throw new AppiumError('no session', 'the new session answer named no session ID');
			return value.sessionId;
		},
		async navigate(session, url) {
			await call('POST', `${sessionPath(session)}/url`, { url });
		},
		async execute(session, script, args = []) {
			return call('POST', `${sessionPath(session)}/execute/sync`, { script, args });
		},
		/** The XML tree of the screen, as the device sees it. */
		async source(session) {
			const value = await call(
				'GET',
				`${sessionPath(session)}/source`,
				undefined,
				SCREEN_TIMEOUT_MS,
			);
			return typeof value === 'string' ? value : String(value?.source ?? '');
		},
		/** A PNG of the screen, as base64. */
		async screenshot(session) {
			const value = await call(
				'GET',
				`${sessionPath(session)}/screenshot`,
				undefined,
				SCREEN_TIMEOUT_MS,
			);
			return typeof value === 'string' ? value : '';
		},
		/** The log types that the session offers, such as logcat or syslog. */
		async logTypes(session) {
			const value = await call('GET', `${sessionPath(session)}/log/types`);
			return Array.isArray(value) ? value : [];
		},
		/** The lines of one log type. */
		async getLog(session, type) {
			const value = await call('POST', `${sessionPath(session)}/log`, { type });
			return Array.isArray(value) ? value : [];
		},
		async findElements(session, using, value) {
			const found = await call(
				'POST',
				`${sessionPath(session)}/elements`,
				{ using, value },
				SCREEN_TIMEOUT_MS,
			);
			return Array.isArray(found) ? found : [];
		},
		/** A file of the device, as base64. Tries the W3C extension, then Appium's legacy route. */
		async pullFile(session, path) {
			try {
				return await call('POST', `${sessionPath(session)}/execute/sync`, {
					script: 'mobile: pullFile',
					args: [{ remotePath: path }],
				});
			} catch (first) {
				try {
					return await call(
						'POST',
						`${sessionPath(session)}/appium/device/pull_file`,
						{ path },
						SCREEN_TIMEOUT_MS,
					);
				} catch (second) {
					throw new AppiumError(
						second.code ?? first.code ?? 'pull failed',
						`${first.message}; ${second.message}`,
					);
				}
			}
		},
		/** Runs one device shell command where a driver allows it. App Automate keeps adb_shell disabled. */
		async shell(session, command, args = [], timeoutMs = 120_000) {
			const value = await call(
				'POST',
				`${sessionPath(session)}/execute/sync`,
				{ script: 'mobile: shell', args: [{ command, args, timeout: timeoutMs }] },
				timeoutMs + 10_000,
			);
			if (typeof value === 'string') return value;
			if (typeof value?.stdout === 'string') return value.stdout;
			return '';
		},
		/** The current context, such as a browser page or `NATIVE_APP` on Android. */
		async context(session) {
			const value = await call('GET', `${sessionPath(session)}/context`);
			return typeof value === 'string' ? value : '';
		},
		async setContext(session, name) {
			await call('POST', `${sessionPath(session)}/context`, { name }, SCREEN_TIMEOUT_MS);
		},
		/** Taps or clicks an element that findElements returned. */
		async clickElement(session, element) {
			await call(
				'POST',
				`${sessionPath(session)}/element/${encodeURIComponent(element)}/click`,
				{},
				SCREEN_TIMEOUT_MS,
			);
		},
		async deleteSession(session) {
			await call('DELETE', sessionPath(session));
		},
	};
}
