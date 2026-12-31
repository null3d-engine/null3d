import { expect, it } from 'bun:test';

/**
 * The examples show what each preset promises, so none of them raises a limit. An example that needs
 * more takes less, or names Ultra.
 */
it('no example raises a limit of the quality presets', async () => {
	const root = new URL('..', import.meta.url).pathname;
	const own = new URL(import.meta.url).pathname;
	const files: string[] = [];
	const raising: string[] = [];
	for await (const file of new Bun.Glob('**/*.{ts,tsx,js,html}').scan(root)) {
		if (file.includes('node_modules/') || `${root}${file}` === own) continue;
		files.push(file);
		// The option of `createEngine`, the engine's call and the message between its threads.
		if (/raise-?limits/i.test(await Bun.file(`${root}${file}`).text())) raising.push(file);
	}
	expect(files).toContain('index.ts');
	for (const showcase of ['creek', 'island', 'skyway'])
		expect(files.some((file) => file.startsWith(`showcase/${showcase}/`))).toBe(true);
	expect(raising).toEqual([]);
});
