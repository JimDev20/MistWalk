<script lang="ts">
	import { app } from '#lib/mistwalk.svelte.ts';
	import { isApk } from '#lib/native.ts';
</script>

{#if app.state.modal === 'gps-modal'}
	<div class="modal" id="gps-modal" role="dialog" aria-modal="true" aria-labelledby="gps-title">
		<div class="modal-card modal-card--narrow">
			<header class="modal-head">
				<div><h2 id="gps-title">{isApk ? 'Location needed' : 'Location is blocked'}</h2></div>
				<button
					class="icon-btn modal-close"
					type="button"
					aria-label="Close"
					onclick={() => app.closeModal('gps-modal')}><svg><use href="#i-close"></use></svg></button
				>
			</header>
			<div class="modal-body">
				<p class="gps-message">
					{app.state.gps.message ||
						(isApk
							? 'MistWalk could not find your location yet. Go outside or near a window, then try again.'
							: 'Your browser did not give MistWalk a GPS fix. Allow location access for this page, then try again.')}
				</p>
				{#if isApk}
					<ol class="gps-steps">
						{#if app.state.gps.page === 'location'}
							<li>Open the phone's location settings below.</li>
							<li>Turn on <strong>Location</strong>.</li>
						{:else}
							<li>Open the phone settings below, then <strong>Permissions</strong>.</li>
							<li>
								Set <strong>Location</strong> to <strong>Allow while using the app</strong>, with
								precise location on.
							</li>
						{/if}
						<li>Come back here and press retry.</li>
					</ol>
				{:else}
					<ol class="gps-steps">
						<li>Open the site settings from the lock icon in the address bar.</li>
						<li>Set <strong>Location</strong> to <strong>Allow</strong>.</li>
						<li>Return here and press retry.</li>
					</ol>
				{/if}
				<div class="gps-actions" class:gps-actions--stack={isApk}>
					{#if isApk}
						<button
							class="btn btn--ghost"
							type="button"
							onclick={() => app.openPhoneSettings(app.state.gps.page)}
							><svg><use href="#i-sliders"></use></svg><span>Open phone settings</span></button
						>
					{/if}
					<button class="btn btn--primary" type="button" onclick={() => app.retryGps()}
						><svg><use href="#i-locate"></use></svg><span>Retry GPS</span></button
					>
					<button class="btn btn--ghost" type="button" onclick={() => app.useSimulatorFromGps()}
						><svg><use href="#i-play"></use></svg><span>Use simulator</span></button
					>
				</div>
				{#if !isApk}
					<p class="micro-note">
						Live GPS requires a secure page: <code>localhost</code> or HTTPS.
					</p>
				{/if}
			</div>
		</div>
	</div>
{/if}
