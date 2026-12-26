/*
 * OpenFreeMap files kept on the phone, so places you have seen or saved still show without internet.
 * OpenFreeMap allows saving an area when the user starts it, with at most 3,000 tiles, 50 MB and
 * 4 downloads at a time (https://openfreemap.org/tos/).
 */

import type { CellBounds } from './types.ts';

const HOST = 'https://tiles.openfreemap.org';
const DB = 'mistwalk-map';
const FRESH_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_UNSAVED = 2500;
export const MAX_TILES = 3000;
export const MAX_BYTES = 50 * 1024 * 1024;
const PARALLEL = 4;
const TILE_ZOOM = 14;
const SHADE_ZOOM = 6;
const FONTS = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'];
const SPRITE = 'files/sprites/ofm_f384/ofm';

interface Item {
	data: ArrayBuffer;
	at: number;
}

export interface SavedArea {
	id: string;
	name: string;
	bounds: CellBounds;
	bytes: number;
	at: number;
	keys: string[];
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	opening ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore('items').createIndex('at', 'at');
			request.result.createObjectStore('areas', { keyPath: 'id' });
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => {
			opening = null;
			reject(request.error);
		};
	});
	return opening;
}

async function run<T>(
	store: 'items' | 'areas',
	mode: IDBTransactionMode,
	work: (store: IDBObjectStore) => IDBRequest<T> | void
): Promise<T | undefined> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(store, mode);
		const request = work(tx.objectStore(store));
		tx.oncomplete = () => resolve(request ? request.result : undefined);
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error);
	});
}

let planet: Promise<string> | null = null;

/** The address of the map data changes every week, so it is looked up once per start. */
function planetTemplate(): Promise<string> {
	planet ??= fetchFile(`${HOST}/planet`)
		.then(async (response) => {
			const template = response.ok ? (await response.json())?.tiles?.[0] : null;
			if (typeof template !== 'string' || !template.startsWith(`${HOST}/`))
				throw new Error('The map address was not found.');
			return template;
		})
		.catch((err) => {
			planet = null;
			throw err;
		});
	return planet;
}

async function addressOf(key: string): Promise<string> {
	const tile = /^planet\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(key);
	if (!tile) return `${HOST}/${key.replace(/^files\//, '')}`;
	return (await planetTemplate())
		.replace('{z}', tile[1])
		.replace('{x}', tile[2])
		.replace('{y}', tile[3]);
}

/** A fetch with a time limit, written so that older Android WebViews understand it too. */
async function fetchFile(url: string, signal?: AbortSignal): Promise<Response> {
	const stop = new AbortController();
	const end = () => stop.abort();
	const timer = setTimeout(end, 20_000);
	if (signal?.aborted) end();
	signal?.addEventListener('abort', end);
	try {
		const response = await fetch(url, { signal: stop.signal });
		const body = await response.arrayBuffer();
		return new Response(response.status === 204 ? null : body, { status: response.status });
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', end);
	}
}

async function download(key: string, signal?: AbortSignal): Promise<ArrayBuffer> {
	const response = await fetchFile(await addressOf(key), signal);
	// Open sea has no tile. An empty one is a valid answer.
	const empty = key.startsWith('planet/') && (response.status === 404 || response.status === 204);
	if (!response.ok && !empty) throw new Error(`The map server answered ${response.status}.`);
	return empty ? new ArrayBuffer(0) : response.arrayBuffer();
}

/** Stored copy first when it is recent, then the internet, then an older stored copy. */
export async function mapFile(key: string, signal?: AbortSignal): Promise<ArrayBuffer> {
	const stored = await run<Item>('items', 'readonly', (s) => s.get(key)).catch(() => undefined);
	if (stored && Date.now() - stored.at < FRESH_MS) return stored.data;
	try {
		const data = await download(key, signal);
		// A full phone must not stop the map from showing.
		await run('items', 'readwrite', (s) => s.put({ data, at: Date.now() }, key)).catch(() => {});
		return data;
	} catch (err) {
		if (stored) return stored.data;
		throw err;
	}
}

export function tileOf(lat: number, lng: number, z: number): { x: number; y: number } {
	const n = 2 ** z;
	const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
	const clamp = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v)));
	return {
		x: clamp(((lng + 180) / 360) * n),
		y: clamp(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n)
	};
}

/** Grows a small view so that a saved area is always at least `km` across. */
export function widen(bounds: CellBounds, km = 10): CellBounds {
	const lat = (bounds.north + bounds.south) / 2;
	const lng = (bounds.east + bounds.west) / 2;
	const dLat = km / 2 / 111.32;
	const dLng = dLat / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
	return {
		north: Math.max(bounds.north, lat + dLat),
		south: Math.min(bounds.south, lat - dLat),
		east: Math.max(bounds.east, lng + dLng),
		west: Math.min(bounds.west, lng - dLng)
	};
}

function tileCount(bounds: CellBounds, top: number): number {
	let total = 0;
	for (let z = 0; z <= top; z += 1) {
		const a = tileOf(bounds.north, bounds.west, z);
		const b = tileOf(bounds.south, bounds.east, z);
		total += (b.x - a.x + 1) * (b.y - a.y + 1);
	}
	return total;
}

/** Every file needed to show the area at any zoom, or null when it is over the allowed size. */
export function areaKeys(bounds: CellBounds): string[] | null {
	if (tileCount(bounds, TILE_ZOOM) + tileCount(bounds, SHADE_ZOOM) > MAX_TILES) return null;
	const keys = ['.json', '.png', '@2x.json', '@2x.png'].map((end) => SPRITE + end);
	for (const font of FONTS)
		for (const range of ['0-255', '256-511', '8192-8447'])
			keys.push(`files/fonts/${encodeURIComponent(font)}/${range}.pbf`);
	for (let z = 0; z <= TILE_ZOOM; z += 1) {
		const a = tileOf(bounds.north, bounds.west, z);
		const b = tileOf(bounds.south, bounds.east, z);
		for (let x = a.x; x <= b.x; x += 1)
			for (let y = a.y; y <= b.y; y += 1) {
				keys.push(`planet/${z}/${x}/${y}.pbf`);
				if (z <= SHADE_ZOOM) keys.push(`files/natural_earth/ne2sr/${z}/${x}/${y}.png`);
			}
	}
	return keys;
}

export async function saveArea(
	name: string,
	view: CellBounds,
	onProgress: (percent: number) => void
): Promise<SavedArea> {
	const bounds = widen(view);
	const keys = areaKeys(bounds);
	if (!keys) throw new Error('That area is too big. Zoom in and try again.');
	const stop = new AbortController();
	let next = 0;
	let done = 0;
	let bytes = 0;
	const worker = async () => {
		while (next < keys.length) {
			const key = keys[next];
			next += 1;
			let data: ArrayBuffer;
			try {
				data = await mapFile(key, stop.signal);
			} catch (err) {
				if (stop.signal.aborted) throw err;
				data = await mapFile(key, stop.signal);
			}
			bytes += data.byteLength;
			if (bytes > MAX_BYTES) throw new Error('That area is over 50 MB. Zoom in and try again.');
			done += 1;
			onProgress(Math.floor((done / keys.length) * 100));
		}
	};
	try {
		await Promise.all(Array.from({ length: PARALLEL }, worker));
	} catch (err) {
		stop.abort();
		throw err;
	}
	const area = { id: `area-${Date.now()}`, name, bounds, bytes, at: Date.now(), keys };
	await run('areas', 'readwrite', (s) => s.put(area));
	return area;
}

export async function savedAreas(): Promise<SavedArea[]> {
	const areas = (await run<SavedArea[]>('areas', 'readonly', (s) => s.getAll())) || [];
	return areas.sort((a, b) => b.at - a.at);
}

export async function deleteArea(id: string): Promise<void> {
	const areas = await savedAreas();
	const gone = areas.find((area) => area.id === id);
	const kept = new Set(areas.filter((area) => area.id !== id).flatMap((area) => area.keys));
	await run('areas', 'readwrite', (s) => s.delete(id));
	await run('items', 'readwrite', (s) => {
		for (const key of gone?.keys || []) if (!kept.has(key)) s.delete(key);
	});
}

/** Removes the oldest files that were only looked at. Saved areas always stay. */
export async function tidyMapFiles(): Promise<void> {
	const keep = new Set((await savedAreas()).flatMap((area) => area.keys));
	const total = (await run<number>('items', 'readonly', (s) => s.count())) || 0;
	let extra = total - keep.size - MAX_UNSAVED;
	if (extra <= 0) return;
	const db = await open();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction('items', 'readwrite');
		const request = tx.objectStore('items').index('at').openCursor();
		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor || extra <= 0) return;
			if (!keep.has(String(cursor.primaryKey))) {
				cursor.delete();
				extra -= 1;
			}
			cursor.continue();
		};
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
	});
}
