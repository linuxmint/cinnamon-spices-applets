import * as wall_clock from "@platform/wall_clock.js";
import type * as mobx from "@vendor/mobx.js";
import type { Mobx_clock } from "./_mobx_clock.js";
import { schedule_ticks } from "./_mobx_tick_scheduling.js";

/**
 * Ticks `clock` at start, at `next_tick_time` and after each time jump.
 * @param clock - The clock to keep up to date.
 * @param next_tick_time - The next time at which `clock` must tick, `null` for none.
 * @returns Disposer.
 */
export function drive_time(
    clock: Mobx_clock,
    next_tick_time: mobx.IComputedValue<number | null>,
): () => void {
    // Its time is stale if it was not driven before
    clock.tick();
    const unsubscribe_wall_clock = wall_clock.subscribe(
        () => void clock.tick(),
    );
    const stop_ticks = schedule_ticks(
        clock.time,
        next_tick_time,
        () => void clock.tick(),
    );
    return () => {
        stop_ticks();
        unsubscribe_wall_clock();
    };
}
