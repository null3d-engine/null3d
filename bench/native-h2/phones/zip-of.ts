// The archive in which the phone service gives a device log, for the tests that stand in for it.

import { deflateRawSync } from 'node:zlib';

/** A zip archive of compressed files, with the header fields that a reader needs. */
export function zipOf(...texts: string[]) {
	const files: Buffer[] = [];
	const list: Buffer[] = [];
	let offset = 0;
	for (const [i, text] of texts.entries()) {
		const name = Buffer.from(`device-${i}.log`);
		const data = deflateRawSync(text);
		const local = Buffer.alloc(30);
		local.write('PK\x03\x04', 'latin1');
		local.writeUInt16LE(name.length, 26);
		const entry = Buffer.alloc(46);
		entry.write('PK\x01\x02', 'latin1');
		entry.writeUInt16LE(8, 10);
		entry.writeUInt32LE(data.length, 20);
		entry.writeUInt16LE(name.length, 28);
		entry.writeUInt32LE(offset, 42);
		files.push(local, name, data);
		list.push(entry, name);
		offset += local.length + name.length + data.length;
	}
	const end = Buffer.alloc(22);
	end.write('PK\x05\x06', 'latin1');
	end.writeUInt16LE(texts.length, 10);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...files, ...list, end]);
}
