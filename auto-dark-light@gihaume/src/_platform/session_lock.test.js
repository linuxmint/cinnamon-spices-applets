/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * The second message must be logged only once the screen is unlocked.
 */

// @ts-expect-error: `imports.searchPath` exists in GJS
imports.searchPath.push("/usr/share/cinnamon/js");
const { create_session_lock } = await import("./session_lock.js");

// Before the locking, as the lock state is only learned from the changes signaled after the creation
const session_lock = create_session_lock();

const MILLISECONDS_PER_SECOND = 1e3;
const DURATION = 5; // seconds

console.log(
    `You must lock the screen now. You have ${DURATION} seconds to do it.`,
);
await new Promise(
    resolve => void setTimeout(resolve, DURATION * MILLISECONDS_PER_SECOND),
);

console.log("Waiting for the screen to be unlocked...");
await session_lock.wait_if_locked();

console.log("The screen is now unlocked.");
