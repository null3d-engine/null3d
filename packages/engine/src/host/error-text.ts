/**
 * An error's name, message and stack, and the same for each error that caused it. V8 repeats the
 * name and the message at the start of the stack, and JavaScriptCore does not, so they go first when
 * the stack lacks the message.
 */
export function errorText(error: Error): string {
	const texts: string[] = [];
	const told = new Set<unknown>();
	for (let at: unknown = error; at instanceof Error && !told.has(at); at = at.cause) {
		told.add(at);
		const title = `${at.name}: ${at.message}`;
		if (!at.stack) texts.push(title);
		else texts.push(at.stack.includes(at.message) ? at.stack : `${title}\n${at.stack}`);
	}
	return texts.join('\nCaused by: ');
}
