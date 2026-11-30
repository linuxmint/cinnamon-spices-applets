import * as mobx from "../../_vendor/mobx.js";
/**
 * Calls `start` each time `condition` becomes true, and the disposer it returned each time `condition` becomes false.
 * @param condition - Checked immediately.
 * @param start - Starts what to run while `condition` is true, returns its disposer.
 * @returns Disposer, also stopping what runs.
 */
export function run_while(condition, start) {
    let stop = null;
    const dispose_reaction = mobx.reaction(
        () => condition.get(),
        is_true => {
            stop?.();
            stop = is_true ? start() : null;
        },
        { fireImmediately: true },
    );
    return () => {
        dispose_reaction();
        stop?.();
    };
}
