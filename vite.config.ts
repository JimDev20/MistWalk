import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import vercel from '@sveltejs/adapter-vercel';
import files from '@sveltejs/adapter-static';
import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig(({ mode }) => {
	// `vite build --mode apk` makes the files inside the Android app: no accounts, no server.
	const apk = mode === 'apk';
	const env: Record<string, string> = apk ? {} : loadEnv(mode, process.cwd(), '');
	const supabaseUrl = env.SUPABASE_URL || '';
	const supabaseKey = env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || '';

	return {
		define: {
			__SUPABASE_URL__: JSON.stringify(supabaseUrl),
			__SUPABASE_ANON_KEY__: JSON.stringify(supabaseKey),
			__APK__: JSON.stringify(apk)
		},
		resolve: apk
			? {
					alias: {
						'@supabase/supabase-js': fileURLToPath(
							new URL('./src/lib/supabase-off.ts', import.meta.url)
						)
					}
				}
			: {},
		worker: { format: 'es' },
		// Older phones keep an older Android System WebView.
		build: apk ? { target: 'chrome74' } : {},
		plugins: [
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true
				},
				adapter: apk ? files({ pages: 'build-apk' }) : vercel({ runtime: 'nodejs24.x' })
			})
		],
		test: {
			expect: { requireAssertions: true },
			projects: [
				{
					extends: './vite.config.ts',
					test: {
						name: 'server',
						environment: 'node',
						include: ['src/**/*.{test,spec}.{js,ts}'],
						exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
					}
				}
			]
		}
	};
});
