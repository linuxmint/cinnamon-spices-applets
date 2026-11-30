import * as mobx from "@vendor/mobx.js";
import * as wall_clock from "@platform/wall_clock.js";

/** The wall time as a MobX observable, to be refreshed by `tick`. */
export class Mobx_clock {
    private static _get_wall_time(): number {
        return Math.floor(wall_clock.get());
    }

    private readonly _time = mobx.observable.box(Mobx_clock._get_wall_time());

    /** Unix timestamp in integer seconds (s), as of the last refresh */
    readonly time = mobx.computed(() => this._time.get());

    tick(): void {
        mobx.runInAction(
            () => void this._time.set(Mobx_clock._get_wall_time()),
        );
    }
}
