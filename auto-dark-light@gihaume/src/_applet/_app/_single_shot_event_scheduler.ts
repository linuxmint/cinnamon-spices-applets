import * as timeout from "@platform/timeout.js";

export class Single_shot_event_scheduler implements Disposable {
    private _timeout_id: ReturnType<typeof timeout.set> | null = null;

    /**
     * If the event is already scheduled, it is replaced.
     * @param delay - In integer seconds (s) greater than 0.
     * @param callback - The function to be executed when the event occurs.
     */
    set(delay: number, callback: () => void): void {
        this.unset();
        this._timeout_id = timeout.set(() => {
            this._timeout_id = null;
            callback();
        }, delay);
    }

    /** If the event is not already scheduled, nothing is done. */
    unset(): void {
        if (this._timeout_id === null) return;
        timeout.clear(this._timeout_id);
        this._timeout_id = null;
    }

    dispose(): void {
        this.unset();
    }
}
