import * as mobx from "../../_vendor/mobx.js";
import * as wall_clock from "../../_platform/wall_clock.js";
/** The wall time as a MobX observable, to be refreshed by `tick`. */
export class Mobx_clock {
    static _get_wall_time() {
        return Math.floor(wall_clock.get());
    }
    _time = mobx.observable.box(Mobx_clock._get_wall_time());
    /** Unix timestamp in integer seconds (s), as of the last refresh */
    time = mobx.computed(() => this._time.get());
    tick() {
        mobx.runInAction(
            () => void this._time.set(Mobx_clock._get_wall_time()),
        );
    }
}
