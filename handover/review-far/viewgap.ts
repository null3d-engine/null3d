import { frameDirection, impostorFrame } from '../review-far-head/packages/impostors/src/octahedral';
for (const n of [4, 5, 10]) {
	const atlas = { columns: n, rows: n };
	const views: number[][] = [];
	for (let f = 0; f < n * n; f++) views.push([...frameDirection(f, atlas, [0, 0, 0])]);
	let worstNearest = 0, worstPicked = 0;
	const steps = 400;
	for (let i = 0; i <= steps; i++) for (let j = 0; j < 4 * steps; j++) {
		const el = (i / steps) * Math.PI / 2, az = (j / (4 * steps)) * 2 * Math.PI;
		const d = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
		let best = -2;
		for (const v of views) best = Math.max(best, d[0] * v[0] + d[1] * v[1] + d[2] * v[2]);
		worstNearest = Math.max(worstNearest, Math.acos(Math.min(1, best)));
		const p = views[impostorFrame(d as [number, number, number], atlas)];
		worstPicked = Math.max(worstPicked, Math.acos(Math.min(1, d[0] * p[0] + d[1] * p[1] + d[2] * p[2])));
	}
	const level = views.filter((v) => Math.abs(v[1]) < 1e-9).map((v) => (Math.atan2(v[0], v[2]) * 180) / Math.PI).sort((a, b) => a - b);
	const gaps = level.map((a, k) => ((level[(k + 1) % level.length] - a + 360) % 360));
	const elev = [...new Set(views.map((v) => ((Math.asin(v[1]) * 180) / Math.PI).toFixed(1)))].sort();
	console.log(`${n}x${n}: worst to nearest view ${(worstNearest * 180 / Math.PI).toFixed(1)} deg, to picked view ${(worstPicked * 180 / Math.PI).toFixed(1)} deg; level views ${level.length}, gaps ${Math.min(...gaps).toFixed(1)}-${Math.max(...gaps).toFixed(1)}; elevations ${elev.join(' ')}`);
}
