import * as mobx from "@vendor/mobx.js";
import { Single_shot_event_scheduler } from "./_single_shot_event_scheduler.js";

const _SCHEDULER_MIN_DELAY = 1;

/**
 * Calls `tick` at `next_tick_time` as measured by `time`, as soon as possible if already past.
 * @param time - The current wall time.
 * @param next_tick_time - The time at which to call `tick`, `null` for none.
 * @param tick - Called when `time` should reach `next_tick_time`, must refresh `time`.
 * @returns Disposer.
 */
export function schedule_ticks(
    time: mobx.IComputedValue<number>,
    next_tick_time: mobx.IComputedValue<number | null>,
    tick: () => void,
): () => void {
    const scheduler = new Single_shot_event_scheduler();
    const schedule = () => {
        const next_time = next_tick_time.get();
        if (next_time === null) {
            scheduler.unset();
            return;
        }
        const delay = next_time - time.get();
        scheduler.set(Math.max(_SCHEDULER_MIN_DELAY, delay), () => {
            tick();
            schedule();
        });
    };
    const dispose_reaction = mobx.autorun(schedule) as () => void;
    return () => {
        dispose_reaction();
        scheduler.dispose();
    };
}
