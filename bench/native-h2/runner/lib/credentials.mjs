// The account of a phone service as this runner uses it: a secret from a home file, the
// Authorization header that carries the account, and the redactor that keeps the account out of
// every line this runner prints or saves.

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Reads a secret from a home file that its owner alone may read. `what` names it in an error. */
function readHomeSecret(home, name, what) {
	const path = join(home, name);
	let mode;
	try {
		mode = statSync(path).mode;
	} catch {
		throw new Error(`no ${what}: put it in ~/${name} and run chmod 600 ~/${name}`);
	}
	if ((mode & 0o077) !== 0)
		throw new Error(`~/${name} can be read by other users: run chmod 600 ~/${name}`);
	const value = readFileSync(path, 'utf8').trim();
	if (!value) throw new Error(`~/${name} is empty: put the ${what} in it`);
	return value;
}

/** Reads the account of a service from its two home files: one for the username, one for the key. */
export function readAccount(service, { userFile, keyFile }, home = homedir()) {
	return {
		user: readHomeSecret(home, userFile, `${service} username`),
		key: readHomeSecret(home, keyFile, `${service} access key`),
	};
}

/** The value of the Authorization header that carries the account. */
export function basicAuth({ user, key }) {
	return `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}`;
}

/** The headers that authenticate a REST or WebDriver call. */
export function authHeaders(credentials) {
	return { authorization: basicAuth(credentials) };
}

/** The query values that the cloud puts a session token in, which the redactor hides. */
const TOKEN_QUERY = /([?&](?:auth_token|access_token|token)=)[^&\s"'<>]+/gi;

/**
 * Removes the account's secrets and session tokens from a text. Every line that leaves this
 * runner for a log or a saved file goes through the redactor.
 */
export function makeRedactor(credentials) {
	const secrets = [credentials.key, credentials.user, basicAuth(credentials).slice('Basic '.length)]
		.filter((secret) => secret.length >= 4)
		.sort((a, b) => b.length - a.length);
	return (text) => {
		let clean = String(text).replace(TOKEN_QUERY, '$1***');
		for (const secret of secrets) clean = clean.split(secret).join('***');
		return clean;
	};
}
