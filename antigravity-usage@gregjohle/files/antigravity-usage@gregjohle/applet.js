const Applet = imports.ui.applet;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Settings = imports.ui.settings;

const UUID = "antigravity-usage@gregjohle";

const COLOR_GOOD = "antigravity-usage-green";
const COLOR_WARNING = "antigravity-usage-yellow";
const COLOR_ERROR = "antigravity-usage-red";

const FETCH_TIMEOUT_SECONDS = 60;

function AntigravityUsageApplet(orientation, panel_height, instance_id) {
    this._init(orientation, panel_height, instance_id);
}

AntigravityUsageApplet.prototype = {
    __proto__: Applet.Applet.prototype,

    _init: function(orientation, panel_height, instance_id) {
        Applet.Applet.prototype._init.call(this, orientation, panel_height, instance_id);

        try {
            this.setAllowedLayout(Applet.AllowedLayout.BOTH);

            this.settings = new Settings.AppletSettings(this, UUID, instance_id);
            this.settings.bind("update-interval", "updateInterval", this.onUpdateIntervalChanged.bind(this));
            this.settings.bind("model-group", "modelGroup", this.onModelGroupChanged.bind(this));
            this.settings.bind("agy-path", "agyPath", this.onAgyPathChanged.bind(this));
            this.settings.bind("last-api-call-time", "lastApiCallTime");

            this._applet_icon = new St.Icon({
                icon_name: "antigravity-usage-symbolic",
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 16,
                style_class: "applet-icon"
            });

            this.label5h = new St.Label({
                text: "--%",
                style_class: "antigravity-usage-label",
                reactive: true,
                track_hover: true
            });
            this.label7d = new St.Label({
                text: "--%",
                style_class: "antigravity-usage-label",
                reactive: true,
                track_hover: true
            });

            this.actor.add(this.label5h, { y_align: St.Align.MIDDLE, y_fill: false });
            this.actor.add(this._applet_icon, { y_align: St.Align.MIDDLE, y_fill: false });
            this.actor.add(this.label7d, { y_align: St.Align.MIDDLE, y_fill: false });

            this.lastData = null;
            this.lastUpdateTime = null;
            this.updateTimer = 0;
            this._fetchTimeoutId = 0;
            this._isFetching = false;
            this._removed = false;
            this._cancellable = null;

            this.set_applet_tooltip("Loading Antigravity usage...");
            this.fetchUsageData();
            this.startTimer();
        } catch (e) {
            this.handleError("Initialization failed: " + e);
        }
    },

    _resolveAgyPath: function() {
        if (this.agyPath && this.agyPath.length > 0) {
            let customPath = this.agyPath;
            if (customPath.startsWith("file://")) {
                const file = Gio.File.new_for_uri(customPath);
                customPath = file.get_path();
            }
            if (customPath && GLib.file_test(customPath, GLib.FileTest.IS_EXECUTABLE)) {
                return customPath;
            }
            return null;
        }

        const inPath = GLib.find_program_in_path("agy");
        if (inPath) {
            return inPath;
        }

        const fallback = GLib.get_home_dir() + "/.local/bin/agy";
        if (GLib.file_test(fallback, GLib.FileTest.IS_EXECUTABLE)) {
            return fallback;
        }

        return null;
    },

    _clearFetchTimeout: function() {
        if (this._fetchTimeoutId > 0) {
            GLib.source_remove(this._fetchTimeoutId);
            this._fetchTimeoutId = 0;
        }
    },

    _parseUsageJson: function(stdout) {
        const trimmed = (stdout || "").trim();
        if (!trimmed) {
            throw new Error("Empty output from agy usage");
        }

        try {
            return JSON.parse(trimmed);
        } catch (_firstErr) {
            const lines = trimmed.split("\n");
            for (let i = lines.length - 1; i >= 0; i--) {
                const line = lines[i].trim();
                if (line.startsWith("{") && line.endsWith("}")) {
                    return JSON.parse(line);
                }
            }
            throw new Error("Could not parse JSON from agy usage output");
        }
    },

    fetchUsageData: function() {
        if (this._removed || this._isFetching) {
            return;
        }

        const agyBin = this._resolveAgyPath();
        if (!agyBin) {
            this.handleError("agy executable not found (set path in applet settings or install to ~/.local/bin/agy)");
            return;
        }

        this._isFetching = true;
        this._cancellable = new Gio.Cancellable();
        this.lastApiCallTime = GLib.get_real_time() / 1000000;

        try {
            const proc = Gio.Subprocess.new(
                [agyBin, "usage", "--json"],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );

            this._clearFetchTimeout();
            this._fetchTimeoutId = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT,
                FETCH_TIMEOUT_SECONDS,
                () => {
                    this._fetchTimeoutId = 0;
                    if (this._isFetching) {
                        try {
                            proc.force_exit();
                        } catch (_e) {
                            // Ignore if already exited
                        }
                        if (this._cancellable) {
                            this._cancellable.cancel();
                        }
                    }
                    return GLib.SOURCE_REMOVE;
                }
            );

            proc.communicate_utf8_async(null, this._cancellable, (source, res) => {
                this._clearFetchTimeout();
                this._isFetching = false;

                if (this._removed) {
                    return;
                }

                try {
                    const [, stdout, stderr] = source.communicate_utf8_finish(res);

                    if (!source.get_successful()) {
                        const errLines = (stderr || "").trim().split("\n").filter(Boolean);
                        const detail = errLines.length > 0 ? errLines[errLines.length - 1] : "exit code " + source.get_exit_status();
                        this.handleError("agy usage failed: " + detail);
                        return;
                    }

                    const parsed = this._parseUsageJson(stdout);
                    if (parsed.status !== "SUCCESS" || !parsed?.command?.data?.groups) {
                        this.handleError("Unexpected agy usage response (status: " + (parsed.status || "unknown") + ")");
                        return;
                    }

                    this.lastData = parsed.command.data;
                    this.lastUpdateTime = GLib.DateTime.new_now_local();
                    this.updateDisplay(this.lastData);
                } catch (e) {
                    if (e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        this.handleError("agy usage timed out after " + FETCH_TIMEOUT_SECONDS + "s");
                    } else {
                        this.handleError("Failed to read agy usage: " + e);
                    }
                }
            });
        } catch (e) {
            this._clearFetchTimeout();
            this._isFetching = false;
            this.handleError("Failed to run agy usage: " + e);
        }
    },

    _usedPercentFromBucket: function(bucket) {
        if (!bucket || typeof bucket.remaining_fraction !== "number") {
            return null;
        }
        return Math.max(0, Math.min(100, (1 - bucket.remaining_fraction) * 100));
    },

    _parseResetTime: function(resetTimeStr) {
        if (!resetTimeStr) {
            return null;
        }
        const dtUTC = GLib.DateTime.new_from_iso8601(resetTimeStr, GLib.TimeZone.new_utc());
        if (!dtUTC || dtUTC.get_year() <= 1970) {
            return null;
        }
        return dtUTC.to_local();
    },

    _findBucketByWindow: function(group, windowName) {
        if (!group || !Array.isArray(group.buckets)) {
            return null;
        }
        return group.buckets.find(b => b.window === windowName) || null;
    },

    _selectGroup: function(groups, key) {
        if (!Array.isArray(groups) || groups.length === 0) {
            return null;
        }
        if (key === "gemini") {
            return groups.find(g =>
                (g.buckets && g.buckets.some(b => b.id && b.id.startsWith("gemini"))) ||
                (g.name && g.name.toLowerCase().includes("gemini"))
            ) || groups[0];
        }
        if (key === "3p") {
            return groups.find(g =>
                (g.buckets && g.buckets.some(b => b.id && b.id.startsWith("3p"))) ||
                (g.name && (g.name.toLowerCase().includes("claude") || g.name.toLowerCase().includes("gpt")))
            ) || groups[1] || groups[0];
        }
        return groups[0];
    },

    _pickPanelBuckets: function(data) {
        const groups = data?.groups || [];
        if (groups.length === 0) {
            return { fiveHour: null, weekly: null };
        }

        if (this.modelGroup === "max") {
            let best5h = null;
            let bestWeekly = null;
            for (const g of groups) {
                const b5 = this._findBucketByWindow(g, "5h");
                const bw = this._findBucketByWindow(g, "weekly");
                if (b5 && (!best5h || b5.remaining_fraction < best5h.remaining_fraction)) {
                    best5h = b5;
                }
                if (bw && (!bestWeekly || bw.remaining_fraction < bestWeekly.remaining_fraction)) {
                    bestWeekly = bw;
                }
            }
            return { fiveHour: best5h, weekly: bestWeekly };
        }

        const group = this._selectGroup(groups, this.modelGroup || "gemini");
        return {
            fiveHour: this._findBucketByWindow(group, "5h"),
            weekly: this._findBucketByWindow(group, "weekly")
        };
    },

    _clearAllColorClasses: function(label) {
        label.remove_style_class_name(COLOR_GOOD);
        label.remove_style_class_name(COLOR_WARNING);
        label.remove_style_class_name(COLOR_ERROR);
    },

    _applyColorClass: function(label, colorClass) {
        this._clearAllColorClasses(label);
        if (colorClass) {
            label.add_style_class_name(colorClass);
        }
    },

    getColorClassForPercent: function(percent) {
        if (percent > 80) {
            return COLOR_ERROR;
        } else if (percent > 60) {
            return COLOR_WARNING;
        } else {
            return COLOR_GOOD;
        }
    },

    setLabelColor: function(label, percent) {
        const colorClass = this.getColorClassForPercent(percent);
        this._applyColorClass(label, colorClass);
    },

    setLabelState: function(label, text, colorClass) {
        label.set_text(text);
        this._applyColorClass(label, colorClass);
    },

    updateDisplay: function(data) {
        try {
            const { fiveHour, weekly } = this._pickPanelBuckets(data);
            if (!fiveHour && !weekly) {
                this.handleError("No usage buckets found in agy usage response");
                return;
            }

            const fiveHourUsed = this._usedPercentFromBucket(fiveHour);
            const weeklyUsed = this._usedPercentFromBucket(weekly);

            let fiveHourText = fiveHourUsed !== null ? fiveHourUsed.toFixed(0) + "%" : "--";
            const fiveHourReset = this._parseResetTime(fiveHour?.reset_time);
            if (fiveHourReset) {
                const now = GLib.DateTime.new_now_local();
                const diffSeconds = fiveHourReset.difference(now) / 1000000;
                if (diffSeconds > 0) {
                    const hours = Math.floor(diffSeconds / 3600);
                    const minutes = Math.floor((diffSeconds % 3600) / 60);
                    fiveHourText += " (" + hours + ":" + minutes.toString().padStart(2, "0") + ")";
                }
            }

            this.label5h.set_text(fiveHourText);
            if (fiveHourUsed !== null) {
                this.setLabelColor(this.label5h, fiveHourUsed);
            } else {
                this._clearAllColorClasses(this.label5h);
            }

            if (weeklyUsed !== null) {
                this.label7d.set_text(weeklyUsed.toFixed(0) + "%");
                this.setLabelColor(this.label7d, weeklyUsed);
            } else {
                this.setLabelState(this.label7d, "--", null);
            }

            this.updateTooltip(data);
        } catch (e) {
            this.handleError("Failed to update display: " + e);
        }
    },

    _formatBucketTooltipLine: function(label, bucket) {
        if (!bucket) {
            return "  " + label + ": not reported";
        }
        const used = this._usedPercentFromBucket(bucket);
        const usedStr = used !== null ? used.toFixed(0) + "% used" : "N/A";
        const resetLocal = this._parseResetTime(bucket.reset_time);
        const resetStr = resetLocal ? resetLocal.format("%X %x") : "N/A (full)";
        return "  " + label + ": " + usedStr + " — resets " + resetStr;
    },

    updateTooltip: function(data) {
        try {
            const sections = [];
            const groups = data?.groups || [];

            for (const group of groups) {
                const lines = [group.name || "Unknown Group"];
                const b5h = this._findBucketByWindow(group, "5h");
                const bWeekly = this._findBucketByWindow(group, "weekly");
                lines.push(this._formatBucketTooltipLine("5-hour", b5h));
                lines.push(this._formatBucketTooltipLine("Weekly", bWeekly));
                sections.push(lines.join("\n"));
            }

            const lastUpdateStr = this.lastUpdateTime ? this.lastUpdateTime.format("%X %x") : "Never";
            sections.push("Last update: " + lastUpdateStr + "\n(Click to refresh)");

            this.set_applet_tooltip(sections.join("\n\n"));
        } catch (e) {
            global.logError(`${UUID}: Failed to update tooltip: ${e}`);
        }
    },

    updateLoop: function() {
        this.fetchUsageData();
        return GLib.SOURCE_CONTINUE;
    },

    stopTimer: function() {
        if (this.updateTimer > 0) {
            GLib.source_remove(this.updateTimer);
            this.updateTimer = 0;
        }
    },

    startTimer: function() {
        this.stopTimer();
        const intervalSeconds = Math.max(1, this.updateInterval || 5) * 60;
        this.updateTimer = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            intervalSeconds,
            this.updateLoop.bind(this)
        );
    },

    onUpdateIntervalChanged: function() {
        this.startTimer();
    },

    onModelGroupChanged: function() {
        if (this.lastData) {
            this.updateDisplay(this.lastData);
        }
    },

    onAgyPathChanged: function() {
        this.fetchUsageData();
        this.startTimer();
    },

    handleError: function(errorMsg) {
        global.logError(`${UUID}: ${errorMsg}`);

        if (this.label5h && this.label7d) {
            this.setLabelState(this.label5h, "Error", COLOR_ERROR);
            this.setLabelState(this.label7d, "", null);
        }

        this.set_applet_tooltip("Error: " + errorMsg + "\n(Click to retry)");
    },

    on_applet_clicked: function() {
        if (!this._isFetching) {
            this.fetchUsageData();
            this.startTimer();
        }
    },

    on_applet_removed_from_panel: function() {
        this._removed = true;
        this.stopTimer();
        this._clearFetchTimeout();
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
    }
};

function main(metadata, orientation, panel_height, instance_id) {
    return new AntigravityUsageApplet(orientation, panel_height, instance_id);
}
