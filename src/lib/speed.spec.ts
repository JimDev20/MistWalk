import { describe, expect, it } from 'vitest';
import { WalkGate } from './core.ts';
import { parsePoint } from './native.ts';

/** Repeatable random numbers with a bell curve. */
function noise(seed: number) {
	let a = seed;
	const next = () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return () => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next());
}

const OPEN = { drift: 3, jitter: 0.6, chip: 0.15, accuracy: 5 };
const CITY = { drift: 8, jitter: 2, chip: 0.5, accuracy: 14 };

/** Ten minutes on a winding way with drifting positions, 20 times over. */
function trip(speed: number, sky: typeof OPEN, chip = true) {
	const sum = { error: 0, count: 0, real: 0, moved: 0, counted: 0 };
	for (let seed = 1; seed <= 20; seed += 1) {
		const g = noise(seed * 77 + 1);
		const gate = new WalkGate();
		const keep = Math.exp(-2 / 40);
		let [x, y, way, ex, ey] = [0, 0, 0, 0, 0];
		for (let i = 0; i < 300; i += 1) {
			if (i) {
				way += g() * 0.08;
				x += Math.cos(way) * speed * 2;
				y += Math.sin(way) * speed * 2;
				sum.real += speed * 2;
			}
			ex = ex * keep + g() * sky.drift * Math.sqrt(1 - keep * keep);
			ey = ey * keep + g() * sky.drift * Math.sqrt(1 - keep * keep);
			const verdict = gate.evaluate({
				lat: 14.55 + (y + ey + g() * sky.jitter) / 111320,
				lng: 121.02 + (x + ex + g() * sky.jitter) / (111320 * Math.cos((14.55 * Math.PI) / 180)),
				accuracy: sky.accuracy,
				speed: chip ? Math.abs(speed + g() * sky.chip) : null,
				speedAccuracy: chip ? sky.chip : null,
				t: 1_700_000_000_000 + i * 2000
			});
			sum.moved += verdict.motion!.moved;
			if (verdict.walking && verdict.accuracyOk) sum.counted += verdict.motion!.moved;
			if (i > 5) {
				sum.error += (verdict.motion!.speed - speed) ** 2;
				sum.count += 1;
			}
		}
	}
	return {
		kmh: Math.sqrt(sum.error / sum.count) * 3.6,
		moved: sum.moved / (sum.real || 1),
		counted: sum.counted / (sum.real || 1),
		metres: sum.moved / 20
	};
}

describe('speed and distance', () => {
	for (const [name, speed] of [
		['stroll', 0.9],
		['walk', 1.4],
		['jog', 2.6],
		['run', 3.6],
		['bike', 5.5]
	] as const) {
		it(`${name}: right in the open and in the city`, () => {
			const open = trip(speed, OPEN);
			const city = trip(speed, CITY);
			expect(open.kmh).toBeLessThan(0.7);
			expect(city.kmh).toBeLessThan(1.6);
			expect(Math.abs(open.moved - 1)).toBeLessThan(0.02);
			expect(Math.abs(city.moved - 1)).toBeLessThan(0.05);
		});
	}

	it('counts walking and jogging fully, running and cycling not', () => {
		expect(trip(1.4, OPEN).counted).toBeGreaterThan(0.97);
		expect(trip(2.6, OPEN).counted).toBeGreaterThan(0.95);
		expect(trip(3.6, OPEN).counted).toBeLessThan(0.15);
		expect(trip(5.5, OPEN).counted).toBeLessThan(0.05);
	});

	it('standing still collects almost nothing', () => {
		expect(trip(0, OPEN).metres).toBeLessThan(10);
		// Between tall buildings some metres remain. A stricter limit would swallow slow strolls (before: 750 m).
		expect(trip(0, CITY).metres).toBeLessThan(200);
	});

	it('works without a speed from the chip', () => {
		expect(trip(1.4, OPEN, false).kmh).toBeLessThan(1.6);
		expect(Math.abs(trip(3.6, OPEN, false).moved - 1)).toBeLessThan(0.05);
	});

	it('does not believe a chip that says 0 while moving', () => {
		const gate = new WalkGate();
		let speed = 0;
		for (let i = 0; i < 20; i += 1)
			speed = gate.evaluate({
				lat: 14.55 + (i * 2.8) / 111320,
				lng: 121.02,
				accuracy: 5,
				speed: 0,
				t: 1_700_000_000_000 + i * 2000
			}).motion!.speed;
		expect(speed).toBeGreaterThan(1.2);
		expect(speed).toBeLessThan(1.6);
	});

	it('follows a change from walking to running within 6 seconds, and adds nothing over a gap', () => {
		const gate = new WalkGate();
		let y = 0;
		let motion = { speed: 0, moved: 0 };
		const t0 = 1_700_000_000_000;
		for (let i = 0; i < 13; i += 1) {
			const speed = i < 10 ? 1.4 : 3.6;
			y += speed * 2;
			motion = gate.evaluate({
				lat: 14.55 + y / 111320,
				lng: 121.02,
				accuracy: 5,
				speed,
				speedAccuracy: 0.2,
				t: t0 + i * 2000
			}).motion!;
		}
		expect(motion.speed).toBeGreaterThan(3.3);
		motion = gate.evaluate({ lat: 14.56, lng: 121.02, accuracy: 5, speed: 1, t: t0 + 90_000 })
			.motion!;
		expect(motion.moved).toBe(0);
	});

	it('reads the speed accuracy from new and old stored lines', () => {
		const read = (row: string) =>
			(parsePoint(row)!.coords as unknown as { speedAccuracy: number | null }).speedAccuracy;
		expect(read('1700000000000,14.5,121.0,5.0,1.40,90.0,0.30')).toBe(0.3);
		expect(read('1700000000000,14.5,121.0,5.0,1.40,90.0,-1.00')).toBeNull();
		expect(read('1700000000000,14.5,121.0,5.0,1.40,90.0')).toBeNull();
	});
});
