/* The Android app has no accounts. Its build uses this file in place of the Supabase library. */
export function createClient(): never {
	throw new Error('Accounts are not part of the Android app.');
}
