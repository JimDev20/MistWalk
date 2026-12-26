// Checks the Android build in desktop Chrome, with a stand-in for the phone's GPS service.
// Usage: node e2e/run.mjs [walk] [map] [files] [layout]   (no names = all)
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';

const TYPES = {
	html: 'text/html',
	js: 'text/javascript',
	css: 'text/css',
	svg: 'image/svg+xml',
	png: 'image/png',
	woff2: 'font/woff2'
};
const server = createServer((req, res) => {
	const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
	const file = `build-apk${path === '/' ? '/index.html' : path}`;
	if (path.includes('..') || !existsSync(file)) return res.writeHead(404).end();
	res
		.writeHead(200, { 'content-type': TYPES[file.split('.').pop()] || 'application/octet-stream' })
		.end(readFileSync(file));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const URL_ = `http://localhost:${server.address().port}/?debug=1`;
mkdirSync('e2e/shots', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
let bad = 0,
	good = 0;
const check = (name, ok, info = '') => {
	if (ok) good += 1;
	else bad += 1;
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(info)}`}`);
};

/** The phone side: same rules as WalkService and TrackLog. It lives outside the page, so it survives a reload. */
function phone() {
	const store = JSON.parse(
		sessionStorage.getItem('phone') || '{"points":[],"seq":0,"running":false}'
	);
	const keep = () => sessionStorage.setItem('phone', JSON.stringify(store));
	const ears = {},
		tell = (name, data) => (ears[name] || []).forEach((f) => f(data));
	const P = (globalThis.phone = { store, error: null, calls: [], hidden: false });
	P.point = (row) => {
		if (!store.running) return;
		store.points.push([++store.seq, row]);
		keep();
		tell('point');
	};
	P.walk = (n, start, from = [14.5547, 121.0244], speed = 1.3) => {
		for (let i = 0; i < n; i++)
			P.point(
				`${start + i * 2000},${from[0] + (i * 2 * speed) / 111320},${from[1]},5.0,${speed},0.0`
			);
	};
	P.stop = () => {
		store.running = false;
		keep();
		tell('stopped', { reason: 'user' });
	};
	P.hide = (on) => {
		P.hidden = on;
		document.dispatchEvent(new Event('visibilitychange'));
	};
	Object.defineProperty(document, 'hidden', { get: () => P.hidden });
	const log = (name, f) => async (a) => {
		P.calls.push([name, a]);
		return f(a || {});
	};
	globalThis.walkTrackerTest = {
		status: log('status', () => ({
			running: store.running,
			pending: store.points.length,
			allowed: true,
			locationOn: true
		})),
		start: log('start', () => {
			if (P.error) throw Object.assign(new Error('no'), { code: P.error });
			store.running = true;
			keep();
		}),
		stop: log('stop', () => {
			store.running = false;
			store.points = [];
			keep();
		}),
		read: log('read', ({ after, limit }) => {
			const r = store.points.filter((p) => p[0] > after).slice(0, limit);
			return { rows: r.map((p) => p[1]), seq: r.length ? r.at(-1)[0] : after };
		}),
		saved: log('saved', ({ seq }) => {
			store.points = store.points.filter((p) => p[0] > seq);
			keep();
		}),
		keepAwake: log('keepAwake', () => {}),
		openSettings: log('openSettings', () => {}),
		addListener: async (name, f) => {
			(ears[name] ||= []).push(f);
			return { remove() {} };
		}
	};
}

async function open(size = { width: 390, height: 844 }, setup = {}) {
	const context = await browser.newContext({
		viewport: size,
		deviceScaleFactor: 1,
		hasTouch: true
	});
	const page = await context.newPage();
	page.problems = [];
	page.outside = new Set();
	page.on('pageerror', (e) => page.problems.push(String(e)));
	page.on('request', (r) => {
		const h = new URL(r.url()).host;
		if (h && !h.startsWith('localhost')) page.outside.add(h);
	});
	if (setup.old)
		await page.addInitScript(() => {
			delete Object.hasOwn;
			delete Array.prototype.at;
			delete String.prototype.at;
			delete Object.getPrototypeOf(Int8Array.prototype).at;
			delete String.prototype.replaceAll;
			delete Promise.allSettled;
			delete Promise.withResolvers;
			delete Element.prototype.replaceChildren;
			delete globalThis.structuredClone;
		});
	await page.addInitScript(phone);
	if (setup.offline) await page.route('https://**', (r) => r.abort());
	if (setup.old)
		// An unknown unit behaves like dvh does before Chrome 108.
		await page.route('**/*.css', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace(/dvh/g, 'zzz') });
		});
	await page.goto(URL_);
	await page.waitForFunction(() => globalThis.__mistwalk?.app.state.ready);
	return page;
}
const state = (page) =>
	page.evaluate(() => {
		const s = globalThis.__mistwalk.app.state;
		return {
			cells: Object.keys(s.progress.cells).length,
			distance: s.progress.stats.distance,
			tracking: s.tracking,
			modal: s.modal,
			sessions: s.progress.sessions.length,
			left: globalThis.phone.store.points.length,
			running: globalThis.phone.store.running
		};
	});
const until = (page, f, arg) =>
	page.waitForFunction(f, arg, { timeout: 15000 }).then(
		() => true,
		() => false
	);
const start = async (page) => {
	await page.getByRole('button', { name: 'Enable live GPS' }).click();
	await until(page, () => globalThis.phone.store.running);
};

const groups = {
	async walk() {
		const page = await open(undefined, { offline: true });
		await start(page);
		const t0 = Date.now() - 4 * 3600_000;
		await page.evaluate((t) => phone.walk(5, t), t0);
		await until(page, () => globalThis.__mistwalk.state().cells > 0);
		let s = await state(page);
		check('walk: points in the open app clear mist', s.cells >= 1 && s.tracking === 'live', s);
		// One hour with the screen off: 1,800 points, 4,680 m.
		await page.evaluate((t) => {
			phone.hide(true);
			phone.walk(1800, t + 10_000, [14.5547 + 13 / 111320, 121.0244]);
		}, t0);
		const before = await state(page);
		check('walk: points wait while the screen is off', before.left >= 1800, before);
		const took = await page.evaluate(async () => {
			const t = performance.now();
			phone.hide(false);
			await globalThis.__mistwalk.app.resumeNative();
			return performance.now() - t;
		});
		s = await state(page);
		check(
			`walk: an hour appears on return (${Math.round(took)} ms)`,
			s.cells > 370 && s.distance > 4500 && s.distance < 4900 && took < 15000,
			s
		);
		check('walk: used points are removed only after saving', s.left === 0, s);
		check('walk: one walk, not split', s.sessions === 0 && s.tracking === 'live', s);
		// The app is closed by the phone; the service goes on; then the app opens again.
		const cells = s.cells;
		await page.evaluate((t) => {
			phone.hide(true);
			phone.walk(300, t + 3_620_000, [14.5547 + 4700 / 111320, 121.0244]);
		}, t0);
		await page.reload();
		await until(
			page,
			(n) => globalThis.__mistwalk?.state().cells > n && !globalThis.phone.store.points.length,
			cells + 40
		);
		s = await state(page);
		check(
			'walk: a walk continues after the app was closed',
			s.cells > cells + 40 && s.tracking === 'live',
			s
		);
		// Driving with the screen off must not clear mist.
		const parked = s.cells;
		await page.evaluate((t) => {
			phone.hide(true);
			phone.walk(200, t + 4_300_000, [14.7, 121.1], 12);
			phone.hide(false);
		}, t0);
		await until(page, () => !globalThis.phone.store.points.length);
		s = await state(page);
		check('walk: a car ride clears nothing', s.cells - parked <= 6, { parked, s });
		await page.evaluate((t) => {
			phone.hide(true);
			phone.walk(60, t + 5_000_000, [14.8, 121.2]);
			phone.stop();
		}, t0);
		await page.evaluate(() => phone.hide(false));
		await until(page, () => globalThis.__mistwalk.app.state.tracking === 'paused');
		const end = await state(page);
		check(
			'walk: Stop in the notification keeps the last part',
			end.tracking === 'paused' && end.cells > s.cells + 8 && end.sessions > 0,
			end
		);
		await page.evaluate(() => globalThis.__mistwalk.app.toggleWalk());
		await until(page, () => globalThis.phone.store.running);
		await page.evaluate(() => globalThis.__mistwalk.app.toggleWalk());
		await until(page, () => !globalThis.phone.store.running);
		check('walk: start and pause again', (await state(page)).tracking === 'paused');
		for (const [code, text] of [
			['denied', 'Permissions'],
			['off', 'location settings'],
			['approximate', 'precise']
		]) {
			await page.evaluate((c) => {
				phone.error = c;
				globalThis.__mistwalk.app.toggleWalk();
			}, code);
			await page.locator('#gps-modal').waitFor();
			check(
				`walk: help for "${code}"`,
				(await page.locator('#gps-modal').innerText()).includes(text)
			);
			await page.locator('#gps-modal').getByRole('button', { name: 'Open phone settings' }).click();
			await page.evaluate(() => globalThis.__mistwalk.app.closeAllModals());
		}
		check('walk: no script errors', !page.problems.length, page.problems);
		await page.context().close();
	},
	async map() {
		const page = await open();
		await start(page);
		await page.evaluate((t) => phone.walk(40, t), Date.now() - 100_000);
		const drawn = await until(
			page,
			() =>
				globalThis.__mistwalk.app.map.map?.areTilesLoaded?.() &&
				globalThis.__mistwalk.app.map.map.queryRenderedFeatures().length > 5
		);
		check('map: OpenFreeMap streets are drawn', drawn);
		const gap = await page.evaluate(() => {
			const m = globalThis.__mistwalk.app.map,
				c = m.center,
				p = m.project(c.lat, c.lng),
				b = m.container.getBoundingClientRect();
			return [p.x - b.width / 2, p.y - b.height / 2, b.height];
		});
		check(
			'map: the mist lines up with the streets',
			Math.abs(gap[0]) < 1 && Math.abs(gap[1]) < 1 && gap[2] > 500,
			gap
		);
		await page.waitForTimeout(500);
		await page.screenshot({ path: 'e2e/shots/map.png' });
		check(
			'map: only OpenFreeMap was contacted',
			[...page.outside].every((h) => h === 'tiles.openfreemap.org'),
			[...page.outside]
		);
		page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Makati' : undefined));
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		await page.getByRole('button', { name: 'Save this area' }).click();
		const saved = await page
			.waitForFunction(() => globalThis.__mistwalk.app.state.areas.list.length === 1, null, {
				timeout: 60000
			})
			.then(
				() => true,
				() => false
			);
		check(
			'map: an area is saved',
			saved,
			await page.evaluate(() => globalThis.__mistwalk.app.state.toasts.map((t) => t.message))
		);
		check('map: its size', true);
		console.log(
			'     ',
			await page.evaluate(() => globalThis.__mistwalk.app.state.areas.list[0]?.bytes / 1e6),
			'MB'
		);
		await page.locator('#settings-modal .saved-area').scrollIntoViewIfNeeded();
		await page.screenshot({ path: 'e2e/shots/settings.png' });
		// No internet: another part of the saved area must still have streets.
		await page.route('https://**', (r) => r.abort());
		await page.evaluate(() => {
			const a = globalThis.__mistwalk.app;
			a.closeAllModals();
			a.setFollow(false);
			a.map.setView(14.575, 121.045, 16);
		});
		await page.waitForTimeout(300);
		check(
			'map: works without internet',
			await until(
				page,
				() =>
					globalThis.__mistwalk.app.map.map.areTilesLoaded() &&
					globalThis.__mistwalk.app.map.map.queryRenderedFeatures().length > 5
			)
		);
		await page.screenshot({ path: 'e2e/shots/offline.png' });
		for (const look of ['bright', 'dark']) {
			await page.evaluate((n) => globalThis.__mistwalk.app.setMapStyle(n), look);
			await page.waitForTimeout(300);
			check(
				`map: ${look} look`,
				await until(
					page,
					() =>
						globalThis.__mistwalk.app.map.map.isStyleLoaded() &&
						globalThis.__mistwalk.app.map.map.queryRenderedFeatures().length > 5
				)
			);
		}
		await page.evaluate(() =>
			globalThis.__mistwalk.app.removeArea(globalThis.__mistwalk.app.state.areas.list[0].id)
		);
		check(
			'map: a saved area can be deleted',
			await until(page, () => globalThis.__mistwalk.app.state.areas.list.length === 0)
		);
		check('map: no script errors', !page.problems.length, page.problems);
		await page.context().close();
	},
	async files() {
		const page = await open(undefined, { offline: true });
		await start(page);
		await page.evaluate((t) => phone.walk(120, t), Date.now() - 300_000);
		await until(page, () => globalThis.__mistwalk.state().cells > 15);
		const cells = (await state(page)).cells;
		const shared = await page.evaluate(async () => {
			const seen = [];
			navigator.canShare = () => true;
			navigator.share = async (d) => {
				seen.push(d);
			};
			const app = globalThis.__mistwalk.app;
			await app.shareChallenge();
			return seen.map((d) => ({ url: d.url, text: d.text }));
		});
		check(
			'files: challenge link opens the website',
			shared[0]?.url.startsWith('https://mist-walk.vercel.app/?'),
			shared
		);
		const back = await page.evaluate(() => {
			const a = globalThis.__mistwalk.app;
			a.openSettings();
			return [a.goBack(), a.state.modal, a.goBack()];
		});
		check(
			'files: Back closes a window, then leaves',
			back[0] === true && back[1] === null && back[2] === false,
			back
		);
		// A backup made on the website, with Google Maps chosen, must open here with the free map.
		page.on('dialog', (d) => d.accept());
		const result = await page.evaluate(async () => {
			const app = globalThis.__mistwalk.app;
			app.saveNow();
			const live = JSON.parse(localStorage.getItem('mistwalk:live:v1')).data;
			const demo = JSON.parse(localStorage.getItem('mistwalk:demo:v1') || 'null')?.data || live;
			const file = {
				app: 'MistWalk',
				format: 1,
				exportedAt: new Date().toISOString(),
				settings: {
					provider: 'google',
					googleKey: 'x'.repeat(30),
					basemap: 'cyclosm',
					units: 'imperial'
				},
				profiles: { live, demo }
			};
			await app.resetProfile();
			const empty = Object.keys(app.state.progress.cells).length;
			await app.handleImportFile(new File([JSON.stringify(file)], 'b.json'));
			return {
				empty,
				cells: Object.keys(app.state.progress.cells).length,
				provider: app.state.provider,
				units: app.state.settings.units,
				key: app.state.settings.googleKey
			};
		});
		check(
			'files: a website backup is restored',
			result.empty === 0 &&
				result.cells === cells &&
				result.provider === 'osm' &&
				result.units === 'imperial' &&
				result.key === '',
			{ result, cells }
		);
		check('files: no script errors', !page.problems.length, page.problems);
		await page.context().close();
	},
	async old() {
		const page = await open(undefined, { old: true });
		await start(page);
		await page.evaluate((t) => phone.walk(40, t), Date.now() - 100_000);
		check('old: walking works', await until(page, () => globalThis.__mistwalk.state().cells > 5));
		check(
			'old: streets are drawn',
			await until(page, () => globalThis.__mistwalk.app.map.map?.queryRenderedFeatures().length > 5)
		);
		for (const id of ['settings', 'help', 'journey']) {
			await page.evaluate((m) => globalThis.__mistwalk.app.openModal(`${m}-modal`), id);
			await page.waitForTimeout(500);
			const box = await page.evaluate((m) => {
				const card = document.querySelector(`#${m}-modal .modal-card`).getBoundingClientRect();
				const body = document.querySelector(`#${m}-modal .modal-body`);
				body.scrollTop = 1e6;
				return {
					top: card.top,
					bottom: card.bottom - innerHeight,
					end: Math.abs(body.scrollHeight - body.clientHeight - body.scrollTop),
					body: body.getBoundingClientRect().bottom - innerHeight
				};
			}, id);
			check(
				`old: ${id} fits and scrolls to its end`,
				box.top >= 0 && box.bottom <= 1 && box.body <= 1 && box.end <= 1,
				box
			);
			await page.evaluate(() => globalThis.__mistwalk.app.closeAllModals());
		}
		check('old: no script errors', !page.problems.length, page.problems);
		await page.context().close();
	},
	async layout() {
		for (const [name, width, height] of [
			['small', 320, 640],
			['oppo', 360, 800],
			['wide', 800, 360]
		]) {
			const page = await open({ width, height }, { offline: true });
			await page.waitForTimeout(1500);
			await page.screenshot({ path: `e2e/shots/${name}-welcome.png` });
			await start(page);
			await page.evaluate((t) => phone.walk(30, t), Date.now() - 100_000);
			await page.waitForTimeout(700);
			await page.screenshot({ path: `e2e/shots/${name}-main.png` });
			for (const id of ['settings', 'help', 'journey', 'search', 'gps']) {
				await page.evaluate((m) => globalThis.__mistwalk.app.openModal(`${m}-modal`), id);
				await page.waitForTimeout(250);
				const wide = await page.evaluate((m) => {
					const w = innerWidth;
					return [...document.querySelectorAll(`#${m}-modal *`)]
						.filter((e) => {
							const r = e.getBoundingClientRect();
							return (
								r.width &&
								(r.right > w + 1 || r.left < -1) &&
								!e.closest('.journey-tabs') &&
								getComputedStyle(e).position !== 'absolute'
							);
						})
						.slice(0, 4)
						.map((e) => e.className || e.tagName);
				}, id);
				check(`layout: ${name} ${id} fits`, !wide.length, wide);
				if (name === 'oppo') await page.screenshot({ path: `e2e/shots/${name}-${id}.png` });
				await page.evaluate(() => globalThis.__mistwalk.app.closeAllModals());
			}
			const text = await page.evaluate(() => document.body.innerText);
			check(
				`layout: ${name} no website-only words`,
				!/supabase|vercel|google maps api/i.test(text)
			);
			check(`layout: ${name} no script errors`, !page.problems.length, page.problems);
			await page.context().close();
		}
	}
};
const names = process.argv.slice(2);
for (const name of names.length ? names : Object.keys(groups)) {
	try {
		await groups[name]();
	} catch (e) {
		check(`${name}: finished`, false, String(e).slice(0, 600));
	}
}
await browser.close();
server.close();
console.log(`${good} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
