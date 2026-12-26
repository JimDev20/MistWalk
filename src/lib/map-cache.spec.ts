import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	areaKeys,
	deleteArea,
	mapFile,
	MAX_TILES,
	saveArea,
	savedAreas,
	tileOf,
	widen
} from './map-cache.ts';
import { parsePoint, trackerErrorText } from './native.ts';

const spot = { north: 14.56, south: 14.55, east: 121.03, west: 121.02 };

function server(size = 100) {
	let open = 0;
	const seen = { urls: [] as string[], most: 0 };
	vi.stubGlobal('fetch', async (url: string) => {
		open += 1;
		seen.most = Math.max(seen.most, open);
		seen.urls.push(url);
		await new Promise((resolve) => setTimeout(resolve, 1));
		open -= 1;
		if (url.endsWith('/planet'))
			return new Response(
				JSON.stringify({ tiles: ['https://tiles.openfreemap.org/planet/week1/{z}/{x}/{y}.pbf'] })
			);
		return new Response(new Uint8Array(size));
	});
	return seen;
}

afterEach(() => vi.unstubAllGlobals());

describe('map files on the phone', () => {
	it('finds the right tile', () => {
		expect(tileOf(14.5547, 121.0244, 14)).toEqual({ x: 13699, y: 7522 });
		expect(tileOf(0, 0, 0)).toEqual({ x: 0, y: 0 });
		expect(tileOf(90, 180, 2)).toEqual({ x: 3, y: 0 });
	});

	it('widens a street view to 10 km and refuses a whole country', () => {
		const wide = widen(spot);
		expect((wide.north - wide.south) * 111.32).toBeCloseTo(10, 1);
		const keys = areaKeys(wide)!;
		expect(keys.length).toBeLessThan(200);
		expect(new Set(keys).size).toBe(keys.length);
		expect(areaKeys({ north: 19, south: 5, east: 127, west: 117 })).toBeNull();
		expect(MAX_TILES).toBe(3000);
	});

	it('saves with 4 downloads at a time, works offline, and deletes only what is not shared', async () => {
		const seen = server();
		const steps: number[] = [];
		const one = await saveArea('Home', spot, (p) => steps.push(p));
		expect(seen.most).toBeLessThanOrEqual(4);
		expect(steps.at(-1)).toBe(100);
		expect(seen.urls.some((url) => url.includes('/planet/week1/14/'))).toBe(true);

		vi.stubGlobal('fetch', async () => {
			throw new TypeError('offline');
		});
		for (const key of one.keys) expect((await mapFile(key)).byteLength).toBe(100);
		await expect(mapFile('planet/14/1/1.pbf')).rejects.toThrow();

		server();
		const two = await saveArea('Beside', { ...spot, east: 121.13, west: 121.12 }, () => {});
		await deleteArea(one.id);
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('offline');
		});
		expect((await savedAreas()).map((area) => area.name)).toEqual(['Beside']);
		for (const key of two.keys) expect((await mapFile(key)).byteLength).toBe(100);
		await expect(mapFile(one.keys.find((key) => !two.keys.includes(key))!)).rejects.toThrow();
	});

	it('stops at 50 MB', async () => {
		server(4 * 1024 * 1024);
		await expect(
			saveArea('Heavy', { north: -30, south: -30.01, east: 20.01, west: 20 }, () => {})
		).rejects.toThrow('50 MB');
	});
});

describe('points from the phone', () => {
	it('reads a stored line', () => {
		const fix = parsePoint('1798262638959,14.5547000,121.0244000,5.0,-1.00,90.0')!;
		expect(fix.timestamp).toBe(1798262638959);
		expect(fix.coords.accuracy).toBe(5);
		expect(fix.coords.speed).toBeNull();
		expect(fix.coords.heading).toBe(90);
		expect(parsePoint('broken')).toBeNull();
	});

	it('explains each problem', () => {
		expect(trackerErrorText('off').page).toBe('location');
		expect(trackerErrorText('denied').page).toBe('app');
		expect(trackerErrorText(undefined).message).toContain('could not start');
	});
});
