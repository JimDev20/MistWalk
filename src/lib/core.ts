/* MistWalk core — pure, testable geography, walking gate, and progress logic. */

import { SpeedMeter, type Motion } from './speed.ts';
import type {
	ActiveSession,
	ArchivedSession,
	CellBounds,
	CellMeta,
	FixInput,
	GridCell,
	LastView,
	LatLng,
	Level,
	LevelDefinition,
	NormalizedFix,
	NoteItem,
	PathPoint,
	PlaceData,
	PlaceItem,
	Progress,
	ProgressSettings,
	ProgressSummary,
	TravelMode,
	Units,
	Verdict
} from './types.ts';

export const EARTH_RADIUS_M = 6378137;
export const MAX_MERCATOR_LAT = 85.05112878;
export const CELL_SIZE_M = 12;
export const WALK_LIMIT_MPS = 3.0; // ~10.8 km/h: a very brisk walk
export const VEHICLE_LIMIT_MPS = 4.2; // ~15 km/h: anything faster cannot unlock
export const BIKE_LIMIT_MPS = 7.0; // ~25 km/h: a brisk bicycle
export const MOTOR_LIMIT_MPS = 22.0; // ~80 km/h: above this is car traffic
export const UNLOCK_ACCURACY_M = 35;
export const VEHICLE_LOCKOUT_MS = 45_000;
export const SPEED_WINDOW_MS = 15_000;
export const SPEED_RECENT_MS = 6_000;
export const SPEED_WINDOW_MIN_MS = 5_000;
export const SPEED_WINDOW_MIN_DISTANCE_M = 8;
export const FAST_CONFIRM_FIXES = 3;
export const VEHICLE_CONFIRM_FIXES = 2;
export const PATH_STEP_M = 4;
export const MAX_PATH_POINTS = 12_000;
export const PROGRESS_VERSION = 3;
export const MAX_SESSION_POINTS = 4_000;
export const MAX_SESSIONS = 60;
export const MAX_NOTE_LENGTH = 280;
export const MAX_PLACE_NAME_LENGTH = 60;

function readFiniteNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value === 'string' && value.trim() !== '') {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

function readNonNegative(value: unknown): number | null {
	const parsed = readFiniteNumber(value);
	return parsed !== null && parsed >= 0 ? parsed : null;
}

function readPositive(value: unknown): number | null {
	const parsed = readFiniteNumber(value);
	return parsed !== null && parsed > 0 ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/* ------------------------------------------------------------------ */
/* Web Mercator helpers                                                */
/* ------------------------------------------------------------------ */

export function clampLat(lat: number): number {
	return Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
}

export function normalizeLng(lng: number): number {
	const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
	return wrapped === -180 ? 180 : wrapped;
}

export function projectMeters(lat: number, lng: number): { x: number; y: number } {
	const safeLat = clampLat(lat);
	return {
		x: (EARTH_RADIUS_M * (normalizeLng(lng) * Math.PI)) / 180,
		y: EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (safeLat * Math.PI) / 360))
	};
}

export function unprojectMeters(x: number, y: number): LatLng {
	return {
		lat: ((2 * Math.atan(Math.exp(y / EARTH_RADIUS_M)) - Math.PI / 2) * 180) / Math.PI,
		lng: ((x / EARTH_RADIUS_M) * 180) / Math.PI
	};
}

/* ------------------------------------------------------------------ */
/* The 12-metre grid                                                   */
/* ------------------------------------------------------------------ */

export function cellKey(x: number, y: number): string {
	return `${x.toString(36)}_${y.toString(36)}`;
}

const CELL_KEY_PART = /^-?[0-9a-z]+$/;

export function parseCellKey(key: unknown): GridCell | null {
	if (typeof key !== 'string') return null;
	const parts = key.split('_');
	if (parts.length !== 2) return null;
	if (!CELL_KEY_PART.test(parts[0]) || !CELL_KEY_PART.test(parts[1])) return null;
	const x = Number.parseInt(parts[0], 36);
	const y = Number.parseInt(parts[1], 36);
	if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
	if (cellKey(x, y) !== key) return null;
	return { x, y, key };
}

export function cellFromLatLng(lat: number, lng: number, size = CELL_SIZE_M): GridCell {
	const { x, y } = projectMeters(lat, lng);
	const cx = Math.floor(x / size);
	const cy = Math.floor(y / size);
	return { x: cx, y: cy, key: cellKey(cx, cy) };
}

export function cellFromKey(key: unknown): GridCell | null {
	return parseCellKey(key);
}

export function cellToBounds(cell: Pick<GridCell, 'x' | 'y'>, size = CELL_SIZE_M): CellBounds {
	const nw = unprojectMeters(cell.x * size, (cell.y + 1) * size);
	const se = unprojectMeters((cell.x + 1) * size, cell.y * size);
	return {
		west: nw.lng,
		north: nw.lat,
		east: se.lng,
		south: se.lat
	};
}

export function cellCenter(cell: Pick<GridCell, 'x' | 'y'>, size = CELL_SIZE_M): LatLng {
	return unprojectMeters((cell.x + 0.5) * size, (cell.y + 0.5) * size);
}

export function cellCorners(cell: Pick<GridCell, 'x' | 'y'>, size = CELL_SIZE_M): LatLng[] {
	const b = cellToBounds(cell, size);
	return [
		{ lat: b.north, lng: b.west },
		{ lat: b.north, lng: b.east },
		{ lat: b.south, lng: b.east },
		{ lat: b.south, lng: b.west }
	];
}

/** Approximate ground area of one cell at a given latitude. */
export function cellAreaM2(lat: number, size = CELL_SIZE_M): number {
	const safe = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, Math.abs(lat)));
	const scale = Math.cos((safe * Math.PI) / 180);
	return size * size * scale * scale;
}

/* ------------------------------------------------------------------ */
/* Distance / bearing                                                  */
/* ------------------------------------------------------------------ */

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

export function haversineMeters(a: LatLng, b: LatLng): number {
	const dLat = toRad(b.lat - a.lat);
	const dLng = toRad(b.lng - a.lng);
	const lat1 = toRad(a.lat);
	const lat2 = toRad(b.lat);
	const sinLat = Math.sin(dLat / 2);
	const sinLng = Math.sin(dLng / 2);
	const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
	return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDegrees(a: LatLng, b: LatLng): number {
	const lat1 = toRad(a.lat);
	const lat2 = toRad(b.lat);
	const dLng = toRad(b.lng - a.lng);
	const y = Math.sin(dLng) * Math.cos(lat2);
	const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
	return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Interpolate a great-circle-ish line into points no more than stepM apart. */
export function interpolatePoints(from: LatLng, to: LatLng, stepM = PATH_STEP_M): LatLng[] {
	if (!from || !to) return [];
	const total = haversineMeters(from, to);
	if (!Number.isFinite(total) || total < 0.01) return [{ ...to }];
	if (total > 250) return [{ ...to }];
	const steps = Math.max(1, Math.ceil(total / Math.max(1, stepM)));
	const points = [];
	for (let i = 1; i <= steps; i += 1) {
		const f = i / steps;
		points.push({
			lat: from.lat + (to.lat - from.lat) * f,
			lng: from.lng + (to.lng - from.lng) * f
		});
	}
	return points;
}

export function cellsAlongLine(from: LatLng, to: LatLng, stepM = 5): GridCell[] {
	const seen = new Set();
	const cells = [];
	for (const point of interpolatePoints(from, to, stepM)) {
		const cell = cellFromLatLng(point.lat, point.lng);
		if (!seen.has(cell.key)) {
			seen.add(cell.key);
			cells.push(cell);
		}
	}
	return cells;
}

/* ------------------------------------------------------------------ */
/* Walking-only gate                                                   */
/* ------------------------------------------------------------------ */

export function normalizeFix(input: FixInput | null | undefined): NormalizedFix | null {
	if (!input || typeof input !== 'object') return null;
	const lat = readFiniteNumber(input.lat);
	const lng = readFiniteNumber(input.lng);
	if (lat === null || lng === null) return null;
	if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
	const rawAccuracy = readFiniteNumber(input.accuracy);
	const accuracy = rawAccuracy === null ? null : Math.max(0, rawAccuracy);
	const rawT = readFiniteNumber(input.t);
	const t = rawT === null || rawT <= 0 ? Date.now() : rawT;
	const rawSpeed = readFiniteNumber(input.speed);
	const speed = rawSpeed !== null && rawSpeed >= 0 && rawSpeed < 120 ? rawSpeed : null;
	const rawHeading = readFiniteNumber(input.heading);
	const heading = rawHeading !== null && rawHeading >= 0 && rawHeading < 360 ? rawHeading : null;
	const rawSpeedAccuracy = readFiniteNumber(input.speedAccuracy);
	const speedAccuracy =
		rawSpeedAccuracy !== null && rawSpeedAccuracy > 0 && rawSpeedAccuracy < 50
			? rawSpeedAccuracy
			: null;
	return { lat, lng, accuracy, t, speed, speedAccuracy, heading };
}

/**
 * Classify a ground speed into the transport mode that best matches it.
 * Unknown or non-positive speeds are treated as walking.
 */
export function travelModeForSpeed(speed: number | null | undefined): TravelMode {
	const value = Number(speed);
	if (!Number.isFinite(value) || value <= WALK_LIMIT_MPS) return 'walk';
	if (value <= VEHICLE_LIMIT_MPS) return 'run';
	if (value <= BIKE_LIMIT_MPS) return 'bike';
	if (value <= MOTOR_LIMIT_MPS) return 'motor';
	return 'car';
}

export const TRAVEL_MODE_LABELS: Record<TravelMode, string> = {
	walk: 'Walk',
	run: 'Run',
	bike: 'Bike',
	motor: 'Motor',
	car: 'Car'
};

/**
 * Stateful gate. Feed it every geolocation fix. It returns whether movement may
 * unlock cells, whether the user appears to be in a vehicle, and the distance
 * that should count toward walking statistics.
 */
export class WalkGate {
	limit: number;
	vehicleLimit: number;
	maxAccuracy: number;
	lockoutMs: number;
	lastFix: NormalizedFix | null;
	lastUnlockFix: NormalizedFix | null;
	vehicleUntil: number;
	lastVehicleMode: TravelMode | null;
	calmFixes: number;
	lastReason: string;
	history: NormalizedFix[];
	fastFixes: number;
	vehicleFixes: number;
	meter = new SpeedMeter();

	constructor({
		limit = WALK_LIMIT_MPS,
		vehicleLimit = VEHICLE_LIMIT_MPS,
		maxAccuracy = UNLOCK_ACCURACY_M,
		lockoutMs = VEHICLE_LOCKOUT_MS
	}: {
		limit?: number;
		vehicleLimit?: number;
		maxAccuracy?: number;
		lockoutMs?: number;
	} = {}) {
		this.limit = limit;
		this.vehicleLimit = vehicleLimit;
		this.maxAccuracy = maxAccuracy;
		this.lockoutMs = lockoutMs;
		this.lastFix = null;
		this.lastUnlockFix = null;
		this.vehicleUntil = 0;
		this.lastVehicleMode = null;
		this.calmFixes = 0;
		this.lastReason = 'ready';
		this.history = [];
		this.fastFixes = 0;
		this.vehicleFixes = 0;
	}

	reset() {
		this.meter.reset();
		this.lastFix = null;
		this.lastUnlockFix = null;
		this.vehicleUntil = 0;
		this.lastVehicleMode = null;
		this.calmFixes = 0;
		this.lastReason = 'ready';
		this.history = [];
		this.fastFixes = 0;
		this.vehicleFixes = 0;
	}

	/** Used when the page resumes: do not bridge a large gap. */
	reanchor() {
		// Start clean. The next fix is treated as a first fix and can only unlock
		// the tile it lands in — never a corridor from the old location.
		this.meter.reset();
		this.lastFix = null;
		this.lastUnlockFix = null;
		this.vehicleUntil = 0;
		this.lastVehicleMode = null;
		this.calmFixes = 0;
		this.history = [];
		this.fastFixes = 0;
		this.vehicleFixes = 0;
	}

	remember(fix: NormalizedFix): void {
		this.history.push(fix);
		while (this.history.length > 1 && fix.t - this.history[0].t > SPEED_WINDOW_MS) {
			this.history.shift();
		}
		if (this.history.length > 96) this.history.splice(0, this.history.length - 96);
	}

	/**
	 * Speed over a span, using net displacement between accurate fixes. Single
	 * jitter spikes cannot satisfy the duration/distance gate, so walking is not
	 * mislabelled as running, cycling, or driving.
	 */
	windowSpeed(
		spanMs = SPEED_WINDOW_MS,
		minMs = SPEED_WINDOW_MIN_MS
	): { speed: number; duration: number; distance: number; trusted: boolean } {
		const samples = this.history.filter(
			(fix) => fix.accuracy === null || fix.accuracy <= this.maxAccuracy
		);
		if (samples.length < 2) return { speed: 0, duration: 0, distance: 0, trusted: false };
		const latest = samples[samples.length - 1];
		let oldest = latest;
		for (let i = samples.length - 2; i >= 0; i -= 1) {
			if (latest.t - samples[i].t > spanMs) break;
			oldest = samples[i];
		}
		const duration = (latest.t - oldest.t) / 1000;
		if (!Number.isFinite(duration) || duration <= 0) {
			return { speed: 0, duration: 0, distance: 0, trusted: false };
		}
		const distance = haversineMeters(oldest, latest);
		const accuracy = Math.max(oldest.accuracy ?? 50, latest.accuracy ?? 50);
		const noise = Math.max(6, Math.min(60, accuracy));
		const trusted =
			duration * 1000 >= minMs && distance >= SPEED_WINDOW_MIN_DISTANCE_M && distance > noise;
		return { speed: distance / duration, duration, distance, trusted };
	}

	/**
	 * A long window catches sustained speed; a recent window makes sure it is
	 * still true. A one-off position shift cannot pull both windows up, and the
	 * device-reported walking speed vetoes false vehicle alarms.
	 */
	confirmedSpeed(fix: NormalizedFix): { speed: number; trusted: boolean } {
		const long = this.windowSpeed(SPEED_WINDOW_MS, SPEED_WINDOW_MIN_MS);
		const recent = this.windowSpeed(SPEED_RECENT_MS, SPEED_WINDOW_MIN_MS);
		const reportedWalking =
			fix.speed !== null && Number.isFinite(fix.speed) && fix.speed <= this.limit;
		const trusted = long.trusted && recent.trusted && !reportedWalking;
		return { speed: trusted ? Math.min(long.speed, recent.speed) : 0, trusted };
	}

	evaluate(input: FixInput): Verdict {
		const fix = normalizeFix(input);
		const motion = fix ? this.meter.update(fix) : undefined;
		return { ...this.judge(fix, motion), motion };
	}

	private judge(fix: NormalizedFix | null, motion?: Motion): Verdict {
		if (!fix) {
			return {
				unlock: false,
				walking: false,
				reason: 'bad-fix',
				distance: 0,
				speed: null,
				mode: 'walk',
				vehicle: false,
				accuracyOk: false
			};
		}
		const accuracyOk = fix.accuracy === null || fix.accuracy <= this.maxAccuracy;

		if (!this.lastFix) {
			this.lastFix = fix;
			this.history = [fix];
			this.lastReason = accuracyOk ? 'first-fix' : 'weak-gps';
			this.lastUnlockFix = accuracyOk ? fix : null;
			return {
				unlock: accuracyOk,
				walking: true,
				reason: this.lastReason,
				distance: 0,
				speed: 0,
				mode: 'walk',
				from: fix,
				to: fix,
				vehicle: false,
				accuracyOk
			};
		}

		const dt = (fix.t - this.lastFix.t) / 1000;
		if (dt < 0.15) {
			return {
				unlock: false,
				walking: false,
				reason: 'duplicate',
				distance: 0,
				speed: null,
				mode: 'walk',
				vehicle: false,
				accuracyOk
			};
		}

		const distance = haversineMeters(this.lastFix, fix);
		const rawSpeed = distance / dt;
		const now = fix.t;

		// A long gap can hide a car journey. Never bridge it.
		if (dt > 120 && distance > 100) {
			this.lastFix = fix;
			// Anchor at the new place. Never let the next walk retroactively unlock
			// the road that was crossed during the gap.
			this.lastUnlockFix = fix;
			this.history = [fix];
			this.fastFixes = 0;
			this.vehicleFixes = 0;
			this.lastReason = 'resume-jump';
			return {
				unlock: false,
				walking: false,
				reason: 'resume-jump',
				distance: 0,
				speed: rawSpeed,
				mode: travelModeForSpeed(rawSpeed),
				vehicle: false,
				accuracyOk
			};
		}

		if (distance > 300 && dt < 60) {
			this.lastFix = fix;
			this.lastUnlockFix = fix;
			this.history = [fix];
			this.fastFixes = 0;
			this.vehicleFixes = 0;
			this.lastReason = 'gps-jump';
			return {
				unlock: false,
				walking: false,
				reason: 'gps-jump',
				distance: 0,
				speed: rawSpeed,
				mode: travelModeForSpeed(rawSpeed),
				vehicle: false,
				accuracyOk
			};
		}

		this.remember(fix);
		let window = this.confirmedSpeed(fix);
		if (window.trusted) {
			if (window.speed > this.vehicleLimit) this.vehicleFixes += 1;
			else this.vehicleFixes = 0;
			if (window.speed > this.limit) this.fastFixes += 1;
			else this.fastFixes = 0;
		} else {
			this.fastFixes = 0;
			this.vehicleFixes = 0;
		}

		if (now < this.vehicleUntil) {
			const calm = rawSpeed >= 0.25 && rawSpeed <= 2.2 && distance >= 0.25 && distance < 15;
			this.calmFixes = calm ? this.calmFixes + 1 : 0;
			this.lastFix = fix;
			// Move the unlock anchor with the vehicle, not with the last footstep.
			this.lastUnlockFix = fix;
			if (this.calmFixes < 3) {
				this.lastReason = 'vehicle-lockout';
				return {
					unlock: false,
					walking: false,
					reason: 'vehicle-lockout',
					distance: 0,
					speed: window.trusted ? window.speed : rawSpeed,
					mode: this.lastVehicleMode ?? 'bike',
					vehicle: true,
					accuracyOk
				};
			}
			// Three calm fixes in a row: assume the walk resumed with a fresh window.
			this.vehicleUntil = 0;
			this.calmFixes = 0;
			this.history = [fix];
			this.fastFixes = 0;
			this.vehicleFixes = 0;
			window = { speed: 0, trusted: false };
		}

		const vehicleConfirmed =
			window.trusted &&
			window.speed > this.vehicleLimit &&
			rawSpeed > this.limit &&
			this.vehicleFixes >= VEHICLE_CONFIRM_FIXES;

		if (vehicleConfirmed) {
			this.vehicleUntil = now + this.lockoutMs;
			this.calmFixes = 0;
			this.lastFix = fix;
			// The vehicle's route must never become a walked corridor later.
			this.lastUnlockFix = fix;
			this.lastReason = 'too-fast';
			const mode = travelModeForSpeed(window.speed);
			this.lastVehicleMode = mode;
			return {
				unlock: false,
				walking: false,
				reason: 'too-fast',
				distance: 0,
				speed: window.speed,
				mode,
				vehicle: true,
				accuracyOk
			};
		}

		const fastConfirmed =
			window.trusted &&
			window.speed > this.limit &&
			rawSpeed > this.limit &&
			this.fastFixes >= FAST_CONFIRM_FIXES;

		if (fastConfirmed) {
			this.lastFix = fix;
			this.lastUnlockFix = fix;
			this.lastReason = 'too-fast';
			return {
				unlock: false,
				walking: false,
				reason: 'too-fast',
				distance: 0,
				speed: window.speed,
				mode: travelModeForSpeed(window.speed),
				from: fix,
				to: fix,
				vehicle: false,
				accuracyOk
			};
		}

		// One isolated quick fix can be GPS jitter. Block that fix from unlocking
		// but stay silent: no vehicle lockout and no false "too fast" warning.
		// When the chip itself measured walking pace, a small hop is only position error and the walk goes on.
		const onlyNoise =
			fix.speed !== null &&
			motion !== undefined &&
			motion.known &&
			motion.speed <= this.limit &&
			fix.speed <= this.limit &&
			distance <= this.limit * dt + Math.min(10, fix.accuracy ?? 0);
		if (accuracyOk && dt >= 0.5 && rawSpeed > this.limit && !onlyNoise) {
			this.lastFix = fix;
			this.lastUnlockFix = fix;
			this.lastReason = 'speed-spike';
			return {
				unlock: false,
				walking: false,
				reason: 'speed-spike',
				distance: 0,
				speed: rawSpeed,
				mode: travelModeForSpeed(rawSpeed),
				from: fix,
				to: fix,
				vehicle: false,
				accuracyOk
			};
		}

		// Only interpolate from a trusted (walking) anchor. If none exists, the
		// current fix can unlock its own tile and nothing behind it.
		const from = this.lastUnlockFix || fix;
		this.lastFix = fix;

		if (distance < 0.8) {
			this.lastReason = accuracyOk ? 'stationary' : 'weak-gps';
			if (accuracyOk) this.lastUnlockFix = fix;
			return {
				unlock: accuracyOk,
				walking: true,
				reason: this.lastReason,
				distance: 0,
				speed: 0,
				mode: 'walk',
				from,
				to: fix,
				vehicle: false,
				accuracyOk
			};
		}

		if (!accuracyOk) {
			this.lastReason = 'weak-gps';
			return {
				unlock: false,
				walking: true,
				reason: 'weak-gps',
				distance: 0,
				speed: rawSpeed,
				mode: travelModeForSpeed(rawSpeed),
				from,
				to: fix,
				vehicle: false,
				accuracyOk
			};
		}

		this.lastUnlockFix = fix;
		this.lastReason = 'walking';
		return {
			unlock: true,
			walking: true,
			reason: 'walking',
			distance,
			speed: window.trusted ? window.speed : rawSpeed,
			mode: 'walk',
			from,
			to: fix,
			vehicle: false,
			accuracyOk
		};
	}
}

/* ------------------------------------------------------------------ */
/* Progress                                                            */
/* ------------------------------------------------------------------ */

export function createProgress(): Progress {
	return {
		version: PROGRESS_VERSION,
		cells: {},
		path: [],
		sessions: [],
		notes: {},
		places: {},
		stats: {
			distance: 0,
			walkingMs: 0,
			sessions: 0,
			unlocks: 0,
			startedAt: Date.now(),
			lastWalkAt: 0
		},
		last: null,
		settings: {
			units: 'metric',
			sound: true,
			haptics: true,
			autoTrack: true,
			wakeLock: true
		}
	};
}

function sanitizePath(value: unknown): PathPoint[] {
	if (!Array.isArray(value)) return [];
	const points: PathPoint[] = [];
	for (const item of value) {
		if (!Array.isArray(item) || item.length < 2) continue;
		const lat = readFiniteNumber(item[0]);
		const lng = readFiniteNumber(item[1]);
		if (lat === null || lng === null) continue;
		if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
		points.push([lat, lng, readNonNegative(item[2]) ?? 0]);
	}
	return points;
}

function sanitizeCells(value: unknown): Record<string, CellMeta> {
	const cells: Record<string, CellMeta> = {};
	if (!isRecord(value)) return cells;
	for (const [key, rawMeta] of Object.entries(value)) {
		const cell = parseCellKey(key);
		if (!cell) continue;
		const meta = isRecord(rawMeta) ? rawMeta : {};
		const clean: CellMeta = {
			t: readNonNegative(meta.t) ?? 0,
			n: Math.max(1, Math.floor(readFiniteNumber(meta.n) ?? 1))
		};
		if (typeof meta.s === 'string' && meta.s.trim()) clean.s = meta.s.trim().slice(0, 24);
		const lt = readPositive(meta.lt);
		if (lt !== null) clean.lt = lt;
		if (typeof meta.ls === 'string' && meta.ls.trim()) clean.ls = meta.ls.trim().slice(0, 80);
		cells[cell.key] = clean;
	}
	return cells;
}

function sanitizeProgressSettings(value: unknown): ProgressSettings {
	const source = isRecord(value) ? value : {};
	return {
		units: source.units === 'imperial' ? 'imperial' : 'metric',
		sound: typeof source.sound === 'boolean' ? source.sound : true,
		haptics: typeof source.haptics === 'boolean' ? source.haptics : true,
		autoTrack: typeof source.autoTrack === 'boolean' ? source.autoTrack : true,
		wakeLock: typeof source.wakeLock === 'boolean' ? source.wakeLock : true
	};
}

function sanitizeLastView(value: unknown): LastView | null {
	if (!isRecord(value)) return null;
	const lat = readFiniteNumber(value.lat);
	const lng = readFiniteNumber(value.lng);
	if (lat === null || lng === null) return null;
	if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
	const view: LastView = { lat, lng };
	const zoom = readFiniteNumber(value.zoom);
	if (zoom !== null && zoom >= 1 && zoom <= 24) view.zoom = zoom;
	const at = readNonNegative(value.at);
	if (at !== null) view.at = at;
	return view;
}

export function migrateProgress(raw: unknown): Progress {
	if (!raw || typeof raw !== 'object') return createProgress();
	const source = raw as Record<string, unknown>;
	const base = createProgress();

	const cells = sanitizeCells(source.cells);
	const path = sanitizePath(source.path).slice(-MAX_PATH_POINTS);

	const rawSessions = Array.isArray(source.sessions) ? source.sessions : [];
	const sessionsAll: ArchivedSession[] = [];
	rawSessions.forEach((session, index) => {
		if (!isRecord(session)) return;
		const sessionPath = sanitizePath(session.path).slice(-MAX_SESSION_POINTS);
		let startedAt =
			readPositive(session.startedAt) ??
			readPositive(sessionPath[0]?.[2]) ??
			readPositive(session.endedAt) ??
			0;
		let endedAt = readPositive(session.endedAt) ?? startedAt;
		if (endedAt < startedAt) endedAt = startedAt;
		if (!startedAt && endedAt) startedAt = endedAt;
		const idText = typeof session.id === 'string' ? session.id.trim().slice(0, 80) : '';
		sessionsAll.push({
			id: idText || `walk-${endedAt.toString(36)}-${index}`,
			startedAt,
			endedAt,
			distance: readNonNegative(session.distance) ?? 0,
			walkingMs: readNonNegative(session.walkingMs) ?? 0,
			unlocks: readNonNegative(session.unlocks) ?? 0,
			profile: session.profile === 'demo' ? 'demo' : 'live',
			path: sessionPath
		});
	});
	const sessions = sessionsAll.slice(-MAX_SESSIONS);

	const statsSource = isRecord(source.stats) ? source.stats : {};
	const stats: Progress['stats'] = {
		distance: readNonNegative(statsSource.distance) ?? 0,
		walkingMs: readNonNegative(statsSource.walkingMs) ?? 0,
		sessions: Math.max(
			readNonNegative(statsSource.sessions) ?? 0,
			sessionsAll.length,
			sessions.length
		),
		unlocks: readNonNegative(statsSource.unlocks) ?? Object.keys(cells).length,
		startedAt: readPositive(statsSource.startedAt) ?? base.stats.startedAt,
		lastWalkAt: readNonNegative(statsSource.lastWalkAt) ?? 0
	};

	const notes: Progress['notes'] = {};
	if (isRecord(source.notes)) {
		for (const [key, note] of Object.entries(source.notes)) {
			const cell = parseCellKey(key);
			if (!cell || !isRecord(note)) continue;
			const text = normalizeNote(note.text);
			if (!text) continue;
			notes[cell.key] = { text, t: readNonNegative(note.t) ?? 0 };
		}
	}

	const places: Progress['places'] = {};
	if (isRecord(source.places)) {
		for (const [key, place] of Object.entries(source.places)) {
			const cell = parseCellKey(key);
			if (!cell || !isRecord(place)) continue;
			const rating = normalizePlaceRating(place.rating);
			if (!rating) continue;
			const center = cellCenter(cell);
			const rawLat = readFiniteNumber(place.lat);
			const rawLng = readFiniteNumber(place.lng);
			const lat = rawLat !== null && rawLat >= -90 && rawLat <= 90 ? rawLat : center.lat;
			const lng = rawLng !== null && rawLng >= -180 && rawLng <= 180 ? rawLng : center.lng;
			const item: PlaceData = {
				lat,
				lng,
				rating,
				t: readNonNegative(place.t) ?? 0
			};
			const name = normalizePlaceName(place.name);
			if (name) item.name = name;
			const comment = normalizeNote(place.comment);
			if (comment) item.comment = comment;
			const ut = readPositive(place.ut);
			if (ut !== null) item.ut = ut;
			places[cell.key] = item;
		}
	}

	return {
		version: base.version,
		cells,
		path,
		sessions,
		notes,
		places,
		stats,
		last: sanitizeLastView(source.last),
		settings: sanitizeProgressSettings(source.settings)
	};
}

export function unlockCells(
	progress: Progress,
	cells: GridCell[],
	t = Date.now(),
	source = 'gps',
	visitId = ''
): GridCell[] {
	const added: GridCell[] = [];
	for (const cell of cells) {
		if (!cell || !cell.key) continue;
		const existing = progress.cells[cell.key];
		if (!existing || typeof existing !== 'object') {
			progress.cells[cell.key] = {
				t,
				n: 1,
				s: source,
				...(visitId ? { ls: visitId } : {})
			};
			added.push(cell);
		} else {
			if (!visitId || existing.ls !== visitId) {
				const count = Math.floor(Number(existing.n));
				existing.n = (Number.isFinite(count) && count >= 1 ? count : 1) + 1;
			}
			existing.lt = t;
			if (visitId) existing.ls = visitId;
		}
	}
	progress.stats.unlocks = Object.keys(progress.cells).length;
	return added;
}

export function appendPath(progress: Progress, point: LatLng, t: number): void {
	const path = progress.path;
	const last = path[path.length - 1];
	if (!last) {
		path.push([round5(point.lat), round5(point.lng), t]);
	} else {
		const prev = { lat: last[0], lng: last[1] };
		const gap = haversineMeters(prev, point);
		const age = t - (last[2] || 0);
		if (gap >= 2 || age >= 12_000) {
			path.push([round5(point.lat), round5(point.lng), t]);
		}
	}
	if (path.length > MAX_PATH_POINTS) {
		path.splice(0, path.length - MAX_PATH_POINTS);
	}
}

export function round5(value: number): number {
	return Math.round(value * 100000) / 100000;
}

export function appendSessionPoint(session: ActiveSession, point: LatLng, t = Date.now()): boolean {
	if (!session || !Number.isFinite(point?.lat) || !Number.isFinite(point?.lng)) return false;
	const path = (session.path ||= []);
	const last = path[path.length - 1];
	if (!last) {
		path.push([round5(point.lat), round5(point.lng), t]);
	} else {
		const gap = haversineMeters({ lat: last[0], lng: last[1] }, point);
		const age = t - (last[2] || 0);
		if (gap < PATH_STEP_M && age < 12_000) return false;
		path.push([round5(point.lat), round5(point.lng), t]);
	}
	if (path.length > MAX_SESSION_POINTS) path.splice(0, path.length - MAX_SESSION_POINTS);
	return true;
}

function mergeSessionPath(target: PathPoint[], source: PathPoint[]): PathPoint[] {
	const path = target.slice();
	for (const point of source) {
		if (!Array.isArray(point) || point.length < 2) continue;
		const last = path[path.length - 1];
		if (last && last[0] === point[0] && last[1] === point[1] && last[2] === point[2]) continue;
		path.push(point);
	}
	if (path.length > MAX_SESSION_POINTS) path.splice(0, path.length - MAX_SESSION_POINTS);
	return path;
}

export function groupSessionsByDay(sessions: ArchivedSession[]): ArchivedSession[] {
	const groups = new Map<string, ArchivedSession>();
	const ordered = [...sessions]
		.filter((session) => session && typeof session === 'object')
		.sort(
			(a, b) =>
				(Number(a.startedAt) || Number(a.endedAt) || 0) -
					(Number(b.startedAt) || Number(b.endedAt) || 0) ||
				(Number(a.endedAt) || 0) - (Number(b.endedAt) || 0)
		);
	for (const session of ordered) {
		const stamp = Number(session.startedAt) || Number(session.endedAt) || 0;
		const profile = session.profile === 'demo' ? 'demo' : 'live';
		const key = `${profile}:${dayKey(stamp)}`;
		const path = Array.isArray(session.path) ? session.path.slice(-MAX_SESSION_POINTS) : [];
		const existing = groups.get(key);
		if (!existing) {
			groups.set(key, {
				...session,
				startedAt: Number(session.startedAt) || stamp,
				endedAt: Number(session.endedAt) || stamp,
				distance: Math.max(0, Number(session.distance) || 0),
				walkingMs: Math.max(0, Number(session.walkingMs) || 0),
				unlocks: Math.max(0, Number(session.unlocks) || 0),
				profile,
				path
			});
			continue;
		}
		existing.startedAt = Math.min(existing.startedAt || stamp, stamp);
		existing.endedAt = Math.max(existing.endedAt || 0, Number(session.endedAt) || stamp);
		existing.distance += Math.max(0, Number(session.distance) || 0);
		existing.walkingMs += Math.max(0, Number(session.walkingMs) || 0);
		existing.unlocks += Math.max(0, Number(session.unlocks) || 0);
		existing.path = mergeSessionPath(existing.path, path);
	}
	return [...groups.values()].sort((a, b) => a.startedAt - b.startedAt || a.endedAt - b.endedAt);
}

export function archiveSession(
	progress: Progress,
	session: ActiveSession,
	endedAt = Date.now()
): ArchivedSession | null {
	if (!progress || !session || session.archived) return null;
	const path = Array.isArray(session.path) ? session.path.slice(-MAX_SESSION_POINTS) : [];
	const distance = Math.max(0, Number(session.distance) || 0);
	const unlocks = Math.max(0, Number(session.unlocks) || 0);
	session.archived = true;
	if (path.length < 2 && distance < 1 && unlocks < 1) return null;
	const startedAt = Number(session.startedAt) || Number(path[0]?.[2]) || endedAt;
	const record: ArchivedSession = {
		id: session.id || `walk-${endedAt.toString(36)}`,
		startedAt,
		endedAt,
		distance,
		walkingMs: Math.max(0, Number(session.walkingMs) || 0),
		unlocks,
		profile: session.profile === 'demo' ? 'demo' : 'live',
		path
	};
	const sessions = Array.isArray(progress.sessions) ? progress.sessions : [];
	sessions.push(record);
	progress.sessions = sessions.slice(-MAX_SESSIONS);
	progress.stats = progress.stats || {};
	progress.stats.sessions = (Number(progress.stats.sessions) || 0) + 1;
	return record;
}

export function normalizeNote(text: unknown): string {
	let value = '';
	if (typeof text === 'string') value = text;
	else if (typeof text === 'number' && Number.isFinite(text)) value = String(text);
	return value.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_LENGTH);
}

export function normalizePlaceName(text: unknown): string {
	let value = '';
	if (typeof text === 'string') value = text;
	else if (typeof text === 'number' && Number.isFinite(text)) value = String(text);
	return value.replace(/\s+/g, ' ').trim().slice(0, MAX_PLACE_NAME_LENGTH);
}

export function normalizePlaceRating(value: unknown): number {
	const number = readFiniteNumber(value);
	if (number === null || number <= 0) return 0;
	return Math.max(1, Math.min(5, Math.round(number)));
}

export function setCellNote(
	progress: Progress,
	key: string,
	text: unknown,
	t = Date.now()
): string {
	if (!progress || !parseCellKey(key)) return '';
	const value = normalizeNote(text);
	progress.notes = progress.notes && typeof progress.notes === 'object' ? progress.notes : {};
	if (!value) delete progress.notes[key];
	else progress.notes[key] = { text: value, t };
	return value;
}

export function listCellNotes(progress: Progress): NoteItem[] {
	const notes: NoteItem[] = [];
	if (!progress?.notes) return notes;
	for (const [key, note] of Object.entries(progress.notes)) {
		const cell = parseCellKey(key);
		if (!cell || !note?.text) continue;
		const center = cellCenter(cell);
		notes.push({ key, text: note.text, t: Number(note.t) || 0, lat: center.lat, lng: center.lng });
	}
	return notes.sort((a, b) => b.t - a.t);
}

export function setPlace(
	progress: Progress,
	key: string,
	place: Partial<PlaceData>,
	t = Date.now()
): PlaceData | null {
	const cell = parseCellKey(key);
	if (!progress || !cell || !place) return null;
	const rating = normalizePlaceRating(place.rating);
	if (!rating) return null;
	progress.places = progress.places && typeof progress.places === 'object' ? progress.places : {};
	const existing = progress.places[key];
	const center = cellCenter(cell);
	const latValue = readFiniteNumber(place.lat);
	const lngValue = readFiniteNumber(place.lng);
	const lat = latValue !== null && latValue >= -90 && latValue <= 90 ? latValue : null;
	const lng = lngValue !== null && lngValue >= -180 && lngValue <= 180 ? lngValue : null;
	const data: PlaceData = {
		lat: lat ?? existing?.lat ?? center.lat,
		lng: lng ?? existing?.lng ?? center.lng,
		rating,
		t: existing?.t || t,
		ut: t
	};
	const name = normalizePlaceName(place.name);
	const comment = normalizeNote(place.comment);
	if (name) data.name = name;
	if (comment) data.comment = comment;
	progress.places[key] = data;
	return data;
}

export function removePlace(progress: Progress, key: string): boolean {
	if (!progress?.places || !parseCellKey(key)) return false;
	if (!(key in progress.places)) return false;
	delete progress.places[key];
	return true;
}

export function listPlaces(progress: Progress): PlaceItem[] {
	const places: PlaceItem[] = [];
	if (!progress?.places) return places;
	for (const [key, place] of Object.entries(progress.places)) {
		const cell = parseCellKey(key);
		const rating = normalizePlaceRating(place?.rating);
		if (!cell || !rating) continue;
		const center = cellCenter(cell);
		const rawLat = readFiniteNumber(place.lat);
		const rawLng = readFiniteNumber(place.lng);
		const lat = rawLat !== null && rawLat >= -90 && rawLat <= 90 ? rawLat : center.lat;
		const lng = rawLng !== null && rawLng >= -180 && rawLng <= 180 ? rawLng : center.lng;
		const ut = readPositive(place.ut);
		places.push({
			key,
			lat,
			lng,
			rating,
			name: normalizePlaceName(place.name) || undefined,
			comment: normalizeNote(place.comment) || undefined,
			t: readNonNegative(place.t) ?? 0,
			ut: ut ?? undefined
		});
	}
	return places.sort((a, b) => b.rating - a.rating || (b.ut || b.t) - (a.ut || a.t));
}

export function progressStats(progress: Progress): ProgressSummary {
	const cells = Object.entries(progress.cells || {});
	const sessions = Array.isArray(progress.sessions) ? progress.sessions : [];
	let area = 0;
	let count = 0;
	let visits = 0;
	let favoriteCells = 0;
	let maxVisits = 0;
	const days = new Set<string>();
	let firstAt: number | null = null;
	let lastAt: number | null = null;
	const markDay = (value: unknown): void => {
		const stamp = readFiniteNumber(value);
		if (stamp === null || stamp <= 0) return;
		days.add(dayKey(stamp));
		if (firstAt === null || stamp < firstAt) firstAt = stamp;
		if (lastAt === null || stamp > lastAt) lastAt = stamp;
	};
	for (const [key, meta] of cells) {
		const cell = parseCellKey(key);
		if (!cell) continue;
		count += 1;
		const center = cellCenter(cell);
		area += cellAreaM2(center.lat);
		const rawCount = readFiniteNumber(meta?.n);
		const visitsForCell = rawCount !== null && rawCount >= 1 ? Math.floor(rawCount) : 1;
		visits += visitsForCell;
		maxVisits = Math.max(maxVisits, visitsForCell);
		if (visitsForCell >= 2) favoriteCells += 1;
		markDay(meta?.t);
		markDay(meta?.lt);
	}
	for (const session of sessions) {
		if (!session || typeof session !== 'object') continue;
		markDay(readPositive(session.startedAt) ?? session.endedAt);
	}
	const orderedDays = [...days].sort();
	let streak = 0;
	if (orderedDays.length) {
		const now = new Date();
		const today = dayKey(now.getTime());
		const yesterday = dayKey(
			new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime()
		);
		const lastDay = orderedDays[orderedDays.length - 1];
		if (lastDay === today || lastDay === yesterday) {
			streak = 1;
			for (let i = orderedDays.length - 1; i > 0; i -= 1) {
				const a = new Date(`${orderedDays[i]}T12:00:00`);
				const b = new Date(`${orderedDays[i - 1]}T12:00:00`);
				if (Math.round((a.getTime() - b.getTime()) / 86_400_000) === 1) streak += 1;
				else break;
			}
		}
	}
	const level = levelFor(count);
	const notes = progress.notes && typeof progress.notes === 'object' ? progress.notes : {};
	let noteCount = 0;
	for (const key of Object.keys(notes)) {
		if (parseCellKey(key)) noteCount += 1;
	}
	return {
		cellCount: count,
		areaM2: area,
		visits,
		favoriteCells,
		maxVisits,
		archivedSessions: sessions.length,
		sessions: readNonNegative(progress.stats?.sessions) ?? 0,
		notes: noteCount,
		days: orderedDays.length,
		streak,
		firstAt,
		lastAt,
		level,
		distance: readNonNegative(progress.stats?.distance) ?? 0,
		walkingMs: readNonNegative(progress.stats?.walkingMs) ?? 0
	};
}

export const LEVELS: LevelDefinition[] = [
	{ min: 0, name: 'Mistwalker', tag: 'The map is still sleeping.' },
	{ min: 25, name: 'Pathfinder', tag: 'A trail is forming.' },
	{ min: 100, name: 'Wayfinder', tag: 'Streets remember you.' },
	{ min: 250, name: 'Trailblazer', tag: 'The fog is giving way.' },
	{ min: 600, name: 'Cartographer', tag: 'You are drawing a new world.' },
	{ min: 1500, name: 'Horizon Seeker', tag: 'No street is truly unknown.' },
	{ min: 4000, name: 'Atlas', tag: 'The mist answers to you.' }
];

export function levelFor(cellCount: number): Level {
	let index = 0;
	for (let i = 0; i < LEVELS.length; i += 1) {
		if (cellCount >= LEVELS[i].min) index = i;
	}
	const current = LEVELS[index];
	const next = LEVELS[index + 1] || null;
	const progress = next
		? Math.max(0, Math.min(1, (cellCount - current.min) / (next.min - current.min)))
		: 1;
	return { ...current, index, next, progress };
}

export function dayKey(t: number): string {
	const d = new Date(Number.isFinite(t) ? t : 0);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${y}-${m}-${day}`;
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function formatDistance(meters: number, units: Units = 'metric'): string {
	if (!Number.isFinite(meters)) meters = 0;
	if (units === 'imperial') {
		const feet = meters * 3.28084;
		if (feet < 1000) return `${Math.round(feet)} ft`;
		return `${(feet / 5280).toFixed(feet / 5280 >= 10 ? 1 : 2)} mi`;
	}
	if (meters < 1000) return `${Math.round(meters)} m`;
	return `${(meters / 1000).toFixed(meters / 1000 >= 10 ? 1 : 2)} km`;
}

export function formatArea(m2: number, units: Units = 'metric'): string {
	if (!Number.isFinite(m2)) m2 = 0;
	if (units === 'imperial') {
		const ft2 = m2 * 10.7639;
		if (ft2 < 43560) return `${Math.round(ft2).toLocaleString()} ft²`;
		return `${(ft2 / 43560).toFixed(2)} acres`;
	}
	if (m2 < 10_000) return `${Math.round(m2).toLocaleString()} m²`;
	return `${(m2 / 1_000_000).toFixed(m2 / 1_000_000 >= 10 ? 1 : 2)} km²`;
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return '0 min';
	const totalMinutes = Math.round(ms / 60_000);
	if (totalMinutes < 1) return '<1 min';
	if (totalMinutes < 60) return `${totalMinutes} min`;
	const h = Math.floor(totalMinutes / 60);
	const m = totalMinutes % 60;
	return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatClock(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(totalSeconds / 3600);
	const m = Math.floor((totalSeconds % 3600) / 60);
	const s = totalSeconds % 60;
	if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
	return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatCoordinate(lat: number, lng: number, digits = 5): string {
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '—';
	const ns = lat >= 0 ? 'N' : 'S';
	const ew = lng >= 0 ? 'E' : 'W';
	return `${Math.abs(lat).toFixed(digits)}° ${ns}  ${Math.abs(lng).toFixed(digits)}° ${ew}`;
}

export function formatSpeed(mps: number, units: Units = 'metric'): string {
	if (!Number.isFinite(mps) || mps < 0.05) return '0.0';
	if (units === 'imperial') return (mps * 2.23694).toFixed(1);
	return (mps * 3.6).toFixed(1);
}

export function speedUnit(units: Units = 'metric'): string {
	return units === 'imperial' ? 'mph' : 'km/h';
}

/** Convert viewport screen points back to a geographic line, clipped to bounds. */
export function cellIsInBounds(
	cell: Pick<GridCell, 'x' | 'y'>,
	bounds: CellBounds,
	size = CELL_SIZE_M
): boolean {
	const b = cellToBounds(cell, size);
	return !(
		b.east < bounds.west ||
		b.west > bounds.east ||
		b.north < bounds.south ||
		b.south > bounds.north
	);
}

export function progressToPercent(cellCount: number, total = 1_000_000): number {
	return Math.min(100, (cellCount / total) * 100);
}
