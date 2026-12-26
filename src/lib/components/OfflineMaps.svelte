<script lang="ts">
	import { onMount } from 'svelte';
	import { app } from '#lib/mistwalk.svelte.ts';

	onMount(() => void app.refreshAreas());

	const size = (bytes: number) => `${Math.max(0.1, bytes / 1048576).toFixed(1)} MB`;
</script>

<div class="field">
	<label for="map-style-select">Map look</label>
	<div class="select-wrap">
		<select
			id="map-style-select"
			value={app.state.settings.mapStyle}
			onchange={(event) => app.setMapStyle(event.currentTarget.value)}
		>
			<option value="liberty">Colour</option>
			<option value="bright">Bright</option>
			<option value="dark">Dark</option>
		</select>
		<svg><use href="#i-chevron"></use></svg>
	</div>
</div>
<div class="field">
	<strong>Map without internet</strong>
	<p class="field-note">
		Saves the part of the map you are looking at, at least 10 km across. Use Wi-Fi if you can.
	</p>
	<div class="data-actions">
		<button
			class="btn btn--primary"
			type="button"
			disabled={app.state.areas.saving}
			onclick={() => app.saveThisArea()}
			><svg><use href="#i-download"></use></svg><span
				>{app.state.areas.saving ? `Saving ${app.state.areas.percent}%` : 'Save this area'}</span
			></button
		>
	</div>
	{#each app.state.areas.list as area (area.id)}
		<div class="saved-area">
			<button class="saved-area-name" type="button" onclick={() => app.showArea(area.id)}
				><strong>{area.name}</strong><small>{size(area.bytes)}</small></button
			>
			<button
				class="icon-btn"
				type="button"
				aria-label="Delete {area.name}"
				onclick={() => app.removeArea(area.id)}><svg><use href="#i-trash"></use></svg></button
			>
		</div>
	{/each}
</div>
