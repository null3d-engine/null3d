import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGES = join(import.meta.dirname, '../../..');

/** The files whose channel may go, with the reason. */
const MAY_GO: Readonly<Record<string, string>> = {
	'engine/src/gpu/completion.ts': 'it moves no port: the channel wakes its own thread',
	'sound/src/page.ts': 'the page asks the sketch again, with a new channel, until it answers',
};

/**
 * The channels that `source` makes and does not keep. Firefox drops the unread messages of a moved
 * port once the thread that moved it collects the old port object. So a file keeps the whole
 * channel: in the engine's list, which the stop empties, or in a field of its owner.
 */
function droppedChannels(source: string): string[] {
	return [...source.matchAll(/^.*new MessageChannel\b.*$/gm)]
		.filter(({ 0: line, index }) => {
			if (/^\s*this\.\w+ = new MessageChannel\(\);$/.test(line)) return false;
			const name = /^\s*const (\w+) = new MessageChannel\(\);$/.exec(line)?.[1];
			const next = source.slice(index + line.length + 1).split('\n')[0];
			return name === undefined || next?.trim() !== `channels.push(${name});`;
		})
		.map(([line]) => line.trim());
}

describe('the channels whose ports the engine moves', () => {
	it('stay with their thread in every package', () => {
		const dropped: Record<string, string[]> = {};
		for (const file of new Bun.Glob('*/src/**/*.{ts,js}').scanSync({ cwd: PACKAGES })) {
			if (/\.test\.\w+$/.test(file)) continue;
			const lines = droppedChannels(readFileSync(join(PACKAGES, file), 'utf8'));
			if (lines.length > 0) dropped[file.replaceAll('\\', '/')] = lines;
		}
		// Every file that lets a channel go has its reason, and every reason still has its file.
		expect(Object.keys(dropped).sort()).toEqual(Object.keys(MAY_GO).sort());
		for (const file of Object.keys(MAY_GO)) expect(dropped[file], file).toHaveLength(1);
	});

	it('come from one helper on the page, whose list the stop closes', () => {
		const source = readFileSync(join(PACKAGES, 'engine/src/page/engine.ts'), 'utf8');
		expect(source.split('new MessageChannel(')).toHaveLength(2);
		// The list exists before the first function that makes a channel can run.
		expect(source.indexOf('const channel = () =>')).toBeLessThan(
			source.search(/[ (]channel\(\)[;,)]/),
		);
		expect(source).toContain('of channels) {');
		expect(source).toContain('channels.length = 0;');
	});

	it('are named when a file lets a channel go', () => {
		const bare = 'const channel = new MessageChannel();';
		const moves = 'worker.postMessage({ port: channel.port1 }, [channel.port1]);';
		expect(droppedChannels(`${bare}\n${moves}\n`)).toEqual([bare]);
		const parts = 'const { port1, port2 } = new MessageChannel();';
		expect(droppedChannels(`${parts}\nworker.postMessage({ port1 }, [port1]);\n`)).toEqual([parts]);
		expect(droppedChannels(`${bare}\nchannels.push(channel);\n${moves}\n`)).toEqual([]);
		expect(droppedChannels(`this.channel = new MessageChannel();\n${moves}\n`)).toEqual([]);
	});
});
