import { describe, expect, it } from 'vitest';
import type { ActiveSession, ArchivedSession } from './types.ts';
import {
	CELL_SIZE_M,
	MAX_NOTE_LENGTH,
	PROGRESS_VERSION,
	WalkGate,
	appendPath,
	appendSessionPoint,
	archiveSession,
	cellFromLatLng,
	cellToBounds,
	cellCenter,
	cellCorners,
	cellKey,
	cellsAlongLine,
	createProgress,
	formatArea,
	formatDistance,
	formatDuration,
	groupSessionsByDay,
	haversineMeters,
	interpolatePoints,
	levelFor,
	listCellNotes,
	listPlaces,
	migrateProgress,
	normalizeFix,
	normalizeNote,
	parseCellKey,
	progressStats,
	projectMeters,
	removePlace,
	round5,
	setCellNote,
	setPlace,
	travelModeForSpeed,
	unlockCells,
	unprojectMeters
} from './core.ts';

describe('grid and projection', () => {
	it('round-trips Web Mercator coordinates', () => {
		const points = [
			[14.5547, 121.0244],
			[51.5074, -0.1278],
			[-33.8688, 151.2093],
			[0, 0],
			[85.0, 179.9]
		];
		for (const [lat, lng] of points) {
			const projected = projectMeters(lat, lng);
			const back = unprojectMeters(projected.x, projected.y);
			expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
			expect(Math.abs(back.lng - lng)).toBeLessThan(1e-9);
		}
	});

	it('creates stable cell ids that contain their point', () => {
		const lat = 14.5547;
		const lng = 121.0244;
		const cell = cellFromLatLng(lat, lng);
		expect(cell.key).toBe(cellKey(cell.x, cell.y));
		expect(parseCellKey(cell.key)).toEqual(cell);
		const bounds = cellToBounds(cell);
		expect(bounds.south).toBeLessThanOrEqual(lat);
		expect(lat).toBeLessThanOrEqual(bounds.north);
		expect(bounds.west).toBeLessThanOrEqual(lng);
		expect(lng).toBeLessThanOrEqual(bounds.east);
		expect(haversineMeters(cellCenter(cell), { lat, lng })).toBeLessThan(CELL_SIZE_M);
		expect(cellCorners(cell)).toHaveLength(4);
	});

	it('handles negative coordinates', () => {
		const cell = cellFromLatLng(-33.8688, 151.2093);
		expect(cell.x).toBeGreaterThan(0);
		expect(cell.y).toBeLessThan(0);
		expect(parseCellKey(cell.key)).toEqual(cell);
	});

	it('interpolates a walk without overshooting', () => {
		const from = { lat: 14.5547, lng: 121.0244 };
		const to = { lat: 14.5557, lng: 121.0244 };
		const points = interpolatePoints(from, to, 4);
		expect(points.length).toBeGreaterThanOrEqual(25);
		expect(Math.abs(points[points.length - 1].lat - to.lat)).toBeLessThan(1e-9);
		let last = from;
		let total = 0;
		for (const point of points) {
			total += haversineMeters(last, point);
			last = point;
		}
		expect(total).toBeGreaterThan(100);
		expect(total).toBeLessThan(120);
	});

	it('reveals a contiguous corridor along a straight walk', () => {
		const from = { lat: 14.5547, lng: 121.0244 };
		const to = { lat: 14.5567, lng: 121.0244 };
		const cells = cellsAlongLine(from, to, 4);
		expect(cells.length).toBeGreaterThanOrEqual(18);
		expect(new Set(cells.map((cell) => cell.key)).size).toBe(cells.length);
	});
});

describe('travel mode classification', () => {
	it('maps speed ranges to walk, run, bike, motor, and car', () => {
		expect(travelModeForSpeed(null)).toBe('walk');
		expect(travelModeForSpeed(0)).toBe('walk');
		expect(travelModeForSpeed(3.0)).toBe('walk');
		expect(travelModeForSpeed(3.01)).toBe('run');
		expect(travelModeForSpeed(4.2)).toBe('run');
		expect(travelModeForSpeed(4.21)).toBe('bike');
		expect(travelModeForSpeed(7.0)).toBe('bike');
		expect(travelModeForSpeed(7.01)).toBe('motor');
		expect(travelModeForSpeed(22.0)).toBe('motor');
		expect(travelModeForSpeed(22.01)).toBe('car');
		expect(travelModeForSpeed(40)).toBe('car');
	});
});

describe('walking gate', () => {
	const M_PER_DEG = 111_195;
	const north = (base: { lat: number; lng: number }, meters: number) => ({
		lat: base.lat + meters / M_PER_DEG,
		lng: base.lng
	});

	it('accepts walking at 1.4 m/s', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		const first = gate.evaluate({ lat: 14.5547, lng: 121.0244, accuracy: 8, t: t0 });
		expect(first.unlock).toBe(true);
		expect(first.reason).toBe('first-fix');

		const second = gate.evaluate({ lat: 14.5547126, lng: 121.0244, accuracy: 8, t: t0 + 1000 });
		expect(second.unlock).toBe(true);
		expect(second.reason).toBe('walking');
		expect(second.distance).toBeGreaterThan(1.3);
		expect(second.distance).toBeLessThan(1.5);
	});

	it('blocks an isolated quick fix without naming a vehicle', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		const start = { lat: 14.5547, lng: 121.0244 };
		const car = north(start, 6.68);
		const afterCar = north(car, 1.4);

		expect(gate.evaluate({ ...start, accuracy: 5, t: t0 }).unlock).toBe(true);
		const rejected = gate.evaluate({ ...car, accuracy: 5, t: t0 + 1000 });
		expect(rejected.unlock).toBe(false);
		expect(rejected.reason).toBe('speed-spike');
		expect(rejected.vehicle).toBe(false);
		expect(rejected.mode).toBe('bike');
		expect(rejected.distance).toBe(0);
		expect(gate.vehicleUntil).toBe(0);

		const walking = gate.evaluate({ ...afterCar, accuracy: 5, t: t0 + 2000 });
		expect(walking.unlock).toBe(true);
		expect(walking.from!.lat).toBeCloseTo(car.lat, 6);
	});

	it('ignores a noisy reported speed while actual displacement is walking pace', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		const start = { lat: 14.5547, lng: 121.0244 };
		gate.evaluate({ ...start, accuracy: 5, t: t0 });

		let last = gate.evaluate({ ...start, accuracy: 5, t: t0 });
		for (let second = 1; second <= 10; second += 1) {
			last = gate.evaluate({
				...north(start, 1.4 * second),
				accuracy: 5,
				speed: 9.5,
				t: t0 + second * 1000
			});
			expect(last.vehicle).toBe(false);
			expect(last.reason).not.toBe('too-fast');
			expect(last.mode).toBe('walk');
		}
		expect(last.unlock).toBe(true);
		expect(last.reason).toBe('walking');
		expect(gate.vehicleUntil).toBe(0);
	});

	it('never alarms on one large GPS jump, then keeps walking', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		const start = { lat: 14.5547, lng: 121.0244 };
		gate.evaluate({ ...start, accuracy: 5, t: t0 });
		for (let second = 1; second <= 5; second += 1) {
			gate.evaluate({ ...north(start, 1.4 * second), accuracy: 5, t: t0 + second * 1000 });
		}

		const jumped = north(start, 1.4 * 5 + 20);
		const spike = gate.evaluate({ ...jumped, accuracy: 5, t: t0 + 6000 });
		expect(spike.unlock).toBe(false);
		expect(spike.reason).toBe('speed-spike');
		expect(spike.vehicle).toBe(false);
		expect(gate.vehicleUntil).toBe(0);

		const resumed = gate.evaluate({
			...north(jumped, 1.4),
			accuracy: 5,
			t: t0 + 7000
		});
		expect(resumed.unlock).toBe(true);
		expect(resumed.reason).toBe('walking');
		expect(resumed.mode).toBe('walk');
	});

	it('pauses unlocking for 45 seconds after sustained vehicle speed', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		const start = { lat: 14.5547, lng: 121.0244 };
		gate.evaluate({ ...start, accuracy: 5, t: t0 });

		let car = gate.evaluate({ ...north(start, 12), accuracy: 5, t: t0 + 1000 });
		expect(car.unlock).toBe(false);
		expect(car.vehicle).toBe(false);
		expect(car.reason).toBe('speed-spike');

		let confirmed = car;
		for (let second = 2; second <= 7; second += 1) {
			car = gate.evaluate({ ...north(start, 12 * second), accuracy: 5, t: t0 + second * 1000 });
			expect(car.unlock).toBe(false);
			if (car.vehicle && car.reason === 'too-fast') confirmed = car;
		}
		expect(confirmed.vehicle).toBe(true);
		expect(confirmed.reason).toBe('too-fast');
		expect(confirmed.mode).toBe('motor');

		const stopped = gate.evaluate({
			...north(start, 12 * 7),
			accuracy: 5,
			t: t0 + 30_000
		});
		expect(stopped.unlock).toBe(false);
		expect(stopped.reason).toBe('vehicle-lockout');
		expect(stopped.mode).toBe('motor');

		const sitting = gate.evaluate({
			...north(start, 12 * 7 + 0.02),
			accuracy: 5,
			t: t0 + 31_000
		});
		expect(sitting.unlock).toBe(false);
		expect(sitting.reason).toBe('vehicle-lockout');
		expect(sitting.mode).toBe('motor');

		const a = gate.evaluate({ ...north(start, 12 * 7 + 1.3), accuracy: 5, t: t0 + 32_000 });
		const b = gate.evaluate({ ...north(start, 12 * 7 + 2.6), accuracy: 5, t: t0 + 33_000 });
		const c = gate.evaluate({ ...north(start, 12 * 7 + 3.9), accuracy: 5, t: t0 + 34_000 });
		expect(a.unlock).toBe(false);
		expect(b.unlock).toBe(false);
		expect(c.unlock).toBe(true);
		expect(c.reason).toBe('walking');
		expect(c.mode).toBe('walk');
		expect(c.from!.lat).toBeGreaterThan(north(start, 12 * 7).lat);
	});

	it('starts a fresh first fix after reanchoring', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		gate.evaluate({ lat: 14.5547, lng: 121.0244, accuracy: 5, t: t0 });
		gate.reanchor();
		const result = gate.evaluate({ lat: 14.56, lng: 121.0244, accuracy: 5, t: t0 + 300_000 });
		expect(result.unlock).toBe(true);
		expect(result.reason).toBe('first-fix');
		expect(result.distance).toBe(0);
	});

	it('does not unlock with weak GPS', () => {
		const gate = new WalkGate();
		const result = gate.evaluate({
			lat: 14.5547,
			lng: 121.0244,
			accuracy: 120,
			t: 1_700_000_000_000
		});
		expect(result.unlock).toBe(false);
		expect(result.reason).toBe('weak-gps');
	});

	it('ignores a jump across a long gap', () => {
		const gate = new WalkGate();
		const t0 = 1_700_000_000_000;
		gate.evaluate({ lat: 14.5547, lng: 121.0244, accuracy: 5, t: t0 });
		const result = gate.evaluate({ lat: 14.6, lng: 121.0244, accuracy: 5, t: t0 + 300_000 });
		expect(result.unlock).toBe(false);
		expect(result.reason).toBe('resume-jump');
	});
});

describe('cell key parsing', () => {
	it('accepts only canonical base-36 cell keys', () => {
		const cell = cellFromLatLng(-33.8688, 151.2093);
		expect(parseCellKey(cellKey(cell.x, cell.y))).toEqual(cell);
		expect(parseCellKey('z_1')).toEqual({ x: 35, y: 1, key: 'z_1' });
		expect(parseCellKey('0z_1')).toBeNull();
		expect(parseCellKey('Z_1')).toBeNull();
		expect(parseCellKey(' 1_2')).toBeNull();
		expect(parseCellKey('1_2_3')).toBeNull();
		expect(parseCellKey('+1_2')).toBeNull();
		expect(parseCellKey('zzzzzzzzzzzz_1')).toBeNull();
		expect(parseCellKey('1_')).toBeNull();
		expect(parseCellKey('_1')).toBeNull();
		expect(parseCellKey(42)).toBeNull();
	});
});

describe('fix normalization', () => {
	it('retains a valid heading', () => {
		const fix = normalizeFix({ lat: 14.5547, lng: 121.0244, accuracy: 8, heading: 123.4, t: 1 });
		expect(fix!.heading).toBe(123.4);
	});

	it('drops invalid headings while keeping the fix', () => {
		expect(normalizeFix({ lat: 1, lng: 2, heading: 360 })!.heading).toBeNull();
		expect(normalizeFix({ lat: 1, lng: 2, heading: -1 })!.heading).toBeNull();
		expect(normalizeFix({ lat: 1, lng: 2, heading: 'north' })!.heading).toBeNull();
	});

	it('rejects missing or out-of-range coordinates', () => {
		expect(normalizeFix(null)).toBeNull();
		expect(normalizeFix({})).toBeNull();
		expect(normalizeFix({ lat: '', lng: '' })).toBeNull();
		expect(normalizeFix({ lat: 'north', lng: 2 })).toBeNull();
		expect(normalizeFix({ lat: 91, lng: 2 })).toBeNull();
		expect(normalizeFix({ lat: 14, lng: -181 })).toBeNull();
		expect(normalizeFix({ lat: null, lng: null })).toBeNull();
	});

	it('fills safe defaults for missing or invalid metadata', () => {
		const before = Date.now();
		const fix = normalizeFix({
			lat: '14.5',
			lng: '121',
			accuracy: null,
			speed: 999,
			heading: -10,
			t: 0
		})!;
		const after = Date.now();
		expect(fix.lat).toBe(14.5);
		expect(fix.lng).toBe(121);
		expect(fix.accuracy).toBeNull();
		expect(fix.speed).toBeNull();
		expect(fix.heading).toBeNull();
		expect(fix.t).toBeGreaterThanOrEqual(before);
		expect(fix.t).toBeLessThanOrEqual(after);
	});
});

describe('progress', () => {
	it('keeps unlocked cells permanent and counts them once', () => {
		const progress = createProgress();
		const a = cellFromLatLng(14.5547, 121.0244);
		const b = cellFromLatLng(14.5557, 121.0244);
		const first = unlockCells(progress, [a, b], 1_700_000_000_000);
		expect(first).toHaveLength(2);
		expect(Object.keys(progress.cells)).toHaveLength(2);
		expect(progress.stats.unlocks).toBe(2);

		const again = unlockCells(progress, [a], 1_700_000_100_000);
		expect(again).toHaveLength(0);
		expect(Object.keys(progress.cells)).toHaveLength(2);
		expect(progress.cells[a.key].n).toBe(2);

		const migrated = migrateProgress(JSON.parse(JSON.stringify(progress)));
		expect(Object.keys(migrated.cells)).toHaveLength(2);
		expect(progressStats(migrated).cellCount).toBe(2);
	});

	it('summarizes repeat visits for favorite paths', () => {
		const progress = createProgress();
		const favorite = cellFromLatLng(14.5547, 121.0244);
		const once = cellFromLatLng(14.5557, 121.0244);
		unlockCells(progress, [favorite, once], 1);
		unlockCells(progress, [favorite], 2);
		unlockCells(progress, [favorite], 3);
		const stats = progressStats(progress);
		expect(stats.visits).toBe(4);
		expect(stats.favoriteCells).toBe(1);
		expect(stats.maxVisits).toBe(3);
	});

	it('counts a tile once per walk session without resetting old visits', () => {
		const progress = createProgress();
		const cell = cellFromLatLng(14.5547, 121.0244);
		unlockCells(progress, [cell], 1, 'gps', 'walk-1');
		unlockCells(progress, [cell], 2, 'gps', 'walk-1');
		unlockCells(progress, [cell], 3, 'gps', 'walk-1');
		expect(progress.cells[cell.key].n).toBe(1);
		expect(progress.cells[cell.key].ls).toBe('walk-1');
		unlockCells(progress, [cell], 4, 'gps', 'walk-2');
		expect(progress.cells[cell.key].n).toBe(2);
		expect(progress.cells[cell.key].ls).toBe('walk-2');
	});

	it('upgrades the stored progress version', () => {
		const migrated = migrateProgress({ version: 1, cells: {}, path: [] });
		expect(migrated.version).toBe(PROGRESS_VERSION);
	});

	it('sanitizes malformed stored cells, paths, sessions, stats, notes, places, and views', () => {
		const validCell = cellFromLatLng(14.5547, 121.0244);
		const center = cellCenter(validCell);
		const secondKey = cellKey(1, 2);
		const migrated = migrateProgress({
			version: 1,
			cells: {
				[validCell.key]: { t: '100', n: -3, s: '  gps  ', lt: 200, ls: 'walk-1' },
				bad: { t: 1 },
				'0z_1': { t: 1 }
			},
			path: [
				[14.5547, 121.0244, 100],
				[200, 121, 1],
				['abc', 121, 1],
				['14.5', '121.0', -5],
				[null, null, 1],
				[14.6, 121.1]
			],
			sessions: [
				null,
				'bad',
				{
					startedAt: -1,
					endedAt: 50,
					path: [
						[14.5, 121, 30],
						[999, 0, 1]
					],
					distance: -5,
					walkingMs: '70',
					unlocks: -2
				},
				{ id: '  walk-x  ', startedAt: 100, endedAt: 40, path: 'no' }
			],
			stats: { distance: -10, sessions: 0, unlocks: -1, startedAt: -5, lastWalkAt: 'bad' },
			notes: {
				[validCell.key]: { text: '  hi  ', t: -4 },
				bad: { text: 'nope' },
				[secondKey]: { text: '   ' }
			},
			places: {
				[validCell.key]: {
					rating: '5',
					lat: 999,
					lng: null,
					name: 123,
					comment: '  ok ',
					t: -1,
					ut: 0
				},
				[secondKey]: { rating: 4, lat: '14.5', lng: '121.0', name: null, ut: 5 }
			},
			last: { lat: 999, lng: 121, zoom: 99 },
			settings: { units: 'imperial', sound: 'yes', wakeLock: false }
		});

		expect(Object.keys(migrated.cells)).toEqual([validCell.key]);
		expect(migrated.cells[validCell.key]).toEqual({
			t: 100,
			n: 1,
			s: 'gps',
			lt: 200,
			ls: 'walk-1'
		});
		expect(migrated.path).toEqual([
			[14.5547, 121.0244, 100],
			[14.5, 121, 0],
			[14.6, 121.1, 0]
		]);
		expect(migrated.sessions).toEqual([
			{
				id: `walk-${(50).toString(36)}-2`,
				startedAt: 30,
				endedAt: 50,
				distance: 0,
				walkingMs: 70,
				unlocks: 0,
				profile: 'live',
				path: [[14.5, 121, 30]]
			},
			{
				id: 'walk-x',
				startedAt: 100,
				endedAt: 100,
				distance: 0,
				walkingMs: 0,
				unlocks: 0,
				profile: 'live',
				path: []
			}
		]);
		expect(migrated.stats.distance).toBe(0);
		expect(migrated.stats.walkingMs).toBe(0);
		expect(migrated.stats.sessions).toBe(2);
		expect(migrated.stats.unlocks).toBe(1);
		expect(migrated.stats.startedAt).toBeGreaterThan(0);
		expect(migrated.stats.lastWalkAt).toBe(0);
		expect(migrated.notes).toEqual({ [validCell.key]: { text: 'hi', t: 0 } });
		expect(Object.keys(migrated.places).sort()).toEqual([validCell.key, secondKey].sort());
		expect(migrated.places[validCell.key]).toMatchObject({
			lat: center.lat,
			lng: center.lng,
			rating: 5,
			name: '123',
			comment: 'ok',
			t: 0
		});
		expect('ut' in migrated.places[validCell.key]).toBe(false);
		expect(migrated.places[secondKey]).toEqual({
			lat: 14.5,
			lng: 121,
			rating: 4,
			t: 0,
			ut: 5
		});
		expect(migrated.last).toBeNull();
		expect(migrated.settings).toEqual({
			units: 'imperial',
			sound: true,
			haptics: true,
			autoTrack: true,
			wakeLock: false
		});

		expect(migrateProgress({ last: { lat: '14.5', lng: '121', zoom: 0, at: -5 } }).last).toEqual({
			lat: 14.5,
			lng: 121
		});
	});

	it('repairs malformed cell records when unlocking', () => {
		const progress = createProgress();
		const cell = cellFromLatLng(14.5547, 121.0244);
		const legacy = cellFromLatLng(14.5557, 121.0244);
		(progress.cells as Record<string, unknown>)[cell.key] = { n: 'oops' };
		(progress.cells as Record<string, unknown>)[legacy.key] = null;
		const added = unlockCells(progress, [cell, legacy], 123);
		expect(added.map((item) => item.key)).toEqual([legacy.key]);
		expect(progress.cells[cell.key]).toMatchObject({ n: 2, lt: 123 });
		expect(progress.cells[legacy.key]).toMatchObject({ t: 123, n: 1 });
	});

	it('counts last-visit days and archived sessions toward streak and ignores malformed data', () => {
		const now = new Date();
		const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime();
		const yesterdayNoon = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() - 1,
			12
		).getTime();
		const dayBeforeNoon = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() - 2,
			12
		).getTime();
		const progress = createProgress();
		const first = cellFromLatLng(14.5547, 121.0244);
		const second = cellFromLatLng(14.5557, 121.0244);
		progress.cells[first.key] = { t: yesterdayNoon, n: 1 };
		progress.cells[second.key] = { t: 0, n: 1, lt: dayBeforeNoon };
		progress.cells.bad = { t: todayNoon, n: 1 };
		progress.notes[first.key] = { text: 'note', t: 1 };
		progress.notes.bad = { text: 'bad', t: 1 };
		progress.sessions.push({
			id: 'walk-today',
			startedAt: todayNoon,
			endedAt: todayNoon + 60_000,
			distance: 100,
			walkingMs: 1000,
			unlocks: 1,
			profile: 'live',
			path: []
		});
		progress.stats.sessions = 3;
		progress.stats.distance = 123.4;
		progress.stats.walkingMs = 500;
		const stats = progressStats(progress);
		expect(stats.cellCount).toBe(2);
		expect(stats.visits).toBe(2);
		expect(stats.days).toBe(3);
		expect(stats.streak).toBe(3);
		expect(stats.notes).toBe(1);
		expect(stats.archivedSessions).toBe(1);
		expect(stats.sessions).toBe(3);
		expect(stats.distance).toBe(123.4);
		expect(stats.walkingMs).toBe(500);
		expect(stats.firstAt).toBe(dayBeforeNoon);
		expect(stats.lastAt).toBe(todayNoon);
	});

	it('stores one rated favorite place per tile and migrates it', () => {
		const progress = createProgress();
		const cell = cellFromLatLng(14.5547, 121.0244);
		const saved = setPlace(
			progress,
			cell.key,
			{
				lat: 14.5547,
				lng: 121.0244,
				rating: 4,
				name: '  Bench   view ',
				comment: ' Quiet corner '
			},
			100
		);
		expect(saved).toMatchObject({
			rating: 4,
			name: 'Bench view',
			comment: 'Quiet corner',
			t: 100,
			ut: 100
		});
		setPlace(
			progress,
			cell.key,
			{
				lat: 14.5548,
				lng: 121.0245,
				rating: 5,
				name: 'Bench view',
				comment: ''
			},
			200
		);
		expect(Object.keys(progress.places)).toHaveLength(1);
		expect(listPlaces(progress)[0]).toMatchObject({
			key: cell.key,
			rating: 5,
			name: 'Bench view',
			t: 100,
			ut: 200
		});
		expect(listPlaces(progress)[0].comment).toBeUndefined();
		const migrated = migrateProgress(JSON.parse(JSON.stringify(progress)));
		expect(listPlaces(migrated)[0]).toMatchObject({ key: cell.key, rating: 5 });
		expect(removePlace(progress, cell.key)).toBe(true);
		expect(listPlaces(progress)).toHaveLength(0);
	});

	it('rejects favorite places without a valid rating', () => {
		const progress = createProgress();
		const cell = cellFromLatLng(14.5547, 121.0244);
		expect(setPlace(progress, cell.key, { rating: 0 }, 1)).toBeNull();
		expect(setPlace(progress, cell.key, { rating: 6 }, 1)?.rating).toBe(5);
		expect(setPlace(progress, 'not-a-cell', { rating: 3 }, 1)).toBeNull();
	});

	it('archives a session and counts it once', () => {
		const progress = createProgress();
		const session: ActiveSession = {
			id: 'walk-1',
			startedAt: 1_700_000_000_000,
			distance: 12,
			walkingMs: 9000,
			unlocks: 3,
			profile: 'live',
			pausedAt: null,
			lastAcceptedAt: null,
			speed: 0,
			archived: false,
			path: []
		};
		appendSessionPoint(session, { lat: 14.5547, lng: 121.0244 }, session.startedAt);
		appendSessionPoint(session, { lat: 14.5548, lng: 121.0244 }, session.startedAt + 1000);
		const archived = archiveSession(progress, session, session.startedAt + 2000);
		expect(archived).not.toBeNull();
		expect(archived!.path).toHaveLength(2);
		expect(progress.sessions).toHaveLength(1);
		expect(progress.stats.sessions).toBe(1);
		expect(archiveSession(progress, session, session.startedAt + 3000)).toBeNull();
		expect(progress.sessions).toHaveLength(1);
	});

	it('groups walks into one history record per local day', () => {
		const dayOne = new Date(2026, 0, 15, 9, 0, 0).getTime();
		const dayTwo = new Date(2026, 0, 16, 9, 0, 0).getTime();
		const makeSession = (
			id: string,
			startedAt: number,
			distance: number,
			walkingMs: number,
			unlocks: number,
			baseLat: number
		): ArchivedSession => ({
			id,
			startedAt,
			endedAt: startedAt + 60_000,
			distance,
			walkingMs,
			unlocks,
			profile: 'live',
			path: [
				[baseLat, 121.0244, startedAt],
				[baseLat + 0.0001, 121.0244, startedAt + 30_000]
			]
		});
		const stored = [
			makeSession('walk-1', dayOne, 1200, 900_000, 8, 14.5547),
			makeSession('walk-2', dayOne + 6 * 3_600_000, 800, 600_000, 5, 14.556),
			makeSession('walk-3', dayTwo, 300, 300_000, 2, 14.558)
		];

		const grouped = groupSessionsByDay(stored);
		expect(grouped).toHaveLength(2);
		expect(stored).toHaveLength(3);
		expect(grouped[0].distance).toBe(2000);
		expect(grouped[0].walkingMs).toBe(1_500_000);
		expect(grouped[0].unlocks).toBe(13);
		expect(grouped[0].path).toHaveLength(4);
		expect(grouped[1].distance).toBe(300);
		expect(grouped[1].walkingMs).toBe(300_000);
	});

	it('keeps individual walks for export while grouping history by day', () => {
		const dayOne = new Date(2026, 0, 15, 9, 0, 0).getTime();
		const dayTwo = new Date(2026, 0, 16, 9, 0, 0).getTime();
		const legacySession = (id: string, startedAt: number, distance: number, unlocks: number) => ({
			id,
			startedAt,
			endedAt: startedAt + 60_000,
			distance,
			walkingMs: 30_000,
			unlocks,
			profile: 'live',
			path: [
				[14.5547, 121.0244, startedAt],
				[14.5548, 121.0244, startedAt + 30_000]
			]
		});
		const migrated = migrateProgress({
			version: 2,
			sessions: [
				legacySession('walk-1', dayOne, 10, 1),
				legacySession('walk-2', dayOne + 3_600_000, 20, 2),
				legacySession('walk-3', dayTwo, 30, 3)
			],
			stats: { sessions: 3 }
		});
		expect(migrated.version).toBe(PROGRESS_VERSION);
		expect(migrated.sessions).toHaveLength(3);
		expect(migrated.stats.sessions).toBe(3);
		const grouped = groupSessionsByDay(migrated.sessions);
		expect(grouped).toHaveLength(2);
		expect(grouped[0].distance).toBe(30);
		expect(grouped[0].walkingMs).toBe(60_000);
		expect(grouped[0].unlocks).toBe(3);
		expect(grouped[0].path).toHaveLength(4);
		expect(grouped[1].distance).toBe(30);
	});

	it('normalizes, stores, lists, and migrates tile notes', () => {
		const progress = createProgress();
		const cell = cellFromLatLng(14.5547, 121.0244);
		expect(normalizeNote('  hello \n  mist  ')).toBe('hello mist');
		expect(setCellNote(progress, cell.key, '  hello \n  mist  ', 42)).toBe('hello mist');
		expect(progress.notes[cell.key]).toEqual({ text: 'hello mist', t: 42 });
		const notes = listCellNotes(progress);
		expect(notes).toHaveLength(1);
		expect(notes[0].key).toBe(cell.key);
		expect(notes[0].lat).toBeCloseTo(cellCenter(cell).lat, 6);
		setCellNote(progress, cell.key, '', 43);
		expect(listCellNotes(progress)).toHaveLength(0);

		setCellNote(progress, cell.key, 'saved', 44);
		const migrated = migrateProgress(JSON.parse(JSON.stringify(progress)));
		expect(migrated.notes[cell.key].text).toBe('saved');
		expect(normalizeNote('x'.repeat(MAX_NOTE_LENGTH + 20))).toHaveLength(MAX_NOTE_LENGTH);
	});

	it('decimates and caps the path', () => {
		const progress = createProgress();
		appendPath(progress, { lat: 14.5547, lng: 121.0244 }, 1);
		appendPath(progress, { lat: 14.5547001, lng: 121.0244 }, 2);
		expect(progress.path).toHaveLength(1);
		appendPath(progress, { lat: 14.55472, lng: 121.0244 }, 3);
		expect(progress.path).toHaveLength(2);
		expect(progress.path[1][0]).toBe(round5(14.55472));
	});

	it('advances levels with explored cells', () => {
		expect(levelFor(0).name).toBe('Mistwalker');
		expect(levelFor(25).name).toBe('Pathfinder');
		expect(levelFor(4000).name).toBe('Atlas');
		expect(levelFor(4000).progress).toBe(1);
	});

	it('formats distance, area, and duration', () => {
		expect(formatDistance(500)).toBe('500 m');
		expect(formatDistance(1500)).toBe('1.50 km');
		expect(formatDistance(1609.344, 'imperial')).toBe('1.00 mi');
		expect(formatArea(144)).toBe('144 m²');
		expect(formatDuration(90_000)).toBe('2 min');
	});
});
