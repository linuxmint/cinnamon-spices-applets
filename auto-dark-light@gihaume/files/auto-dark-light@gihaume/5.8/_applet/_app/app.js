import * as mobx from "../../_vendor/mobx.js";
import { convert_unix_to_local_datetime } from "../../_platform/datetime.js";
import * as system_timezone from "../../_platform/system_timezone.js";
import { Daylight_computer } from "./_core/daylight_computer.js";
import { Mobx_clock } from "./_mobx_clock.js";
import { run_while } from "./_mobx_run_while.js";
import { drive_time } from "./_time_driving.js";
function _convert_to_local_datetime(unix_time, timezone) {
    return unix_time === null
        ? null
        : convert_unix_to_local_datetime(unix_time, timezone);
}
export class App {
    _disposers = [];
    dispose() {
        while (this._disposers.length > 0) this._disposers.pop()();
    }
    _clock = new Mobx_clock();
    _daylight;
    /** `null` for auto */
    set manual_location(value) {
        this._clock.tick();
        this._daylight.inputs.manual_location = value;
    }
    _is_appearance_auto;
    set is_appearance_auto(value) {
        this._clock.tick();
        this._is_appearance_auto = value;
    }
    /** `null` outside auto, with the location set manually, or if the timezone has no known location */
    get auto_location() {
        return this._is_appearance_auto
            && this._daylight.inputs.manual_location === null
            ? this._daylight.auto_location
            : null;
    }
    set auto_twilights_level(value) {
        this._clock.tick();
        this._daylight.inputs.auto_twilights_level = value;
    }
    /** `null` for auto */
    set manual_sunrise(value) {
        this._clock.tick();
        this._daylight.inputs.manual_sunrise = value;
    }
    /** `null` for auto */
    set manual_sunset(value) {
        this._clock.tick();
        this._daylight.inputs.manual_sunset = value;
    }
    /** Local time in the system's timezone, `null` outside auto, with the sunrise set manually, or if it or the timezone is unknown */
    get auto_sunrise() {
        return this._is_appearance_auto
            && this._daylight.inputs.manual_sunrise === null
            ? _convert_to_local_datetime(
                  this._daylight.sunrise,
                  this._timezone.get(),
              )
            : null;
    }
    /** Local time in the system's timezone, `null` outside auto, with the sunset set manually, or if it or the timezone is unknown */
    get auto_sunset() {
        return this._is_appearance_auto
            && this._daylight.inputs.manual_sunset === null
            ? _convert_to_local_datetime(
                  this._daylight.sunset,
                  this._timezone.get(),
              )
            : null;
    }
    /** Local time in the system's timezone of the next twilight, `null` outside auto or if it or the timezone is unknown */
    get next_update() {
        return this._is_appearance_auto
            ? _convert_to_local_datetime(
                  this._daylight.next_twilight,
                  this._timezone.get(),
              )
            : null;
    }
    /** Why auto cannot follow the night, `null` if it can or outside auto */
    get failure() {
        if (this._is_appearance_auto) return this._daylight.failure;
        return null;
    }
    _is_appearance_dark;
    /** In auto, set to the night when auto starts and whenever the night changes */
    get is_appearance_dark() {
        return this._is_appearance_dark;
    }
    set is_appearance_dark(value) {
        this._is_appearance_dark = value;
    }
    /** Whether the appearance is the opposite of the night, `null` outside auto or if the night is unknown */
    get is_appearance_unsynced() {
        if (!this._is_appearance_auto) return null;
        const { is_night } = this._daylight;
        return is_night === null ? null : this.is_appearance_dark !== is_night;
    }
    _timezone = mobx.observable.box(system_timezone.get());
    constructor(initials) {
        this._is_appearance_dark = initials.is_appearance_dark;
        this._is_appearance_auto = initials.is_appearance_auto;
        {
            const app = this;
            this._daylight = new Daylight_computer(
                mobx.observable(
                    {
                        get time() {
                            return app._clock.time.get();
                        },
                        get timezone() {
                            return app._timezone.get();
                        },
                        manual_location: initials.manual_location,
                        auto_twilights_level: initials.auto_twilights_level,
                        manual_sunrise: initials.manual_sunrise,
                        manual_sunset: initials.manual_sunset,
                    },
                    {
                        manual_location: mobx.observableRef,
                        manual_sunrise: mobx.observableRef,
                        manual_sunset: mobx.observableRef,
                    },
                ),
            );
        }
        mobx.makeAutoObservable(this._daylight, {
            inputs: false, // Already observable
            auto_location: mobx.computedStruct,
            location: mobx.computedStruct,
            location_twilights: mobx.computedStruct,
        });
        mobx.makeAutoObservable(this, {
            _clock: false,
            _daylight: false, // Already observable
            _timezone: false, // Already observable
            _disposers: false,
            auto_sunrise: mobx.computedStruct,
            auto_sunset: mobx.computedStruct,
            next_update: mobx.computedStruct,
        });
        this._disposers.push(
            system_timezone.subscribe(
                timezone =>
                    void mobx.runInAction(() => {
                        this._clock.tick();
                        this._timezone.set(timezone);
                    }),
            ),
        );
        // In auto only, so that nothing runs for the time in manual
        this._disposers.push(
            run_while(
                mobx.computed(() => this._is_appearance_auto),
                () =>
                    drive_time(
                        this._clock,
                        mobx.computed(() => this._daylight.next_twilight),
                    ),
            ),
        );
        this._disposers.push(
            mobx.autorun(() => {
                if (!this._is_appearance_auto) return;
                const { is_night } = this._daylight;
                if (is_night === null) return;
                mobx.runInAction(
                    () => void (this.is_appearance_dark = is_night),
                );
            }),
        );
    }
}
