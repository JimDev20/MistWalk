// Removes website-only files from the Android app build.
import { rmSync } from 'node:fs';
for (const name of ['admin.html', 'sw.js', 'robots.txt', 'manifest.webmanifest'])
	rmSync(`build-apk/${name}`, { force: true });
