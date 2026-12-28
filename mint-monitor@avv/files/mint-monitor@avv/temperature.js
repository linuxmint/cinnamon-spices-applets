'use strict';

const { Gio, GLib } = imports.gi;

function entries(directory, pattern, cancellable) {
    return new Promise(resolve => {
        directory.enumerate_children_async(Gio.FILE_ATTRIBUTE_STANDARD_NAME, Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_LOW, cancellable, (file, result) => {
                let enumerator;
                try {
                    enumerator = file.enumerate_children_finish(result);
                } catch (_) {
                    resolve([]);
                    return;
                }

                const names = [];
                const onBatch = (source, batch) => {
                    let infos;
                    try {
                        infos = source.next_files_finish(batch);
                    } catch (_) {
                        source.close_async(GLib.PRIORITY_LOW, null, null);
                        resolve([]);
                        return;
                    }
                    if (!infos.length) {
                        source.close_async(GLib.PRIORITY_LOW, null, null);
                        resolve(names.sort());
                        return;
                    }
                    for (const info of infos) {
                        const name = info.get_name();
                        if (pattern.test(name))
                            names.push(name);
                    }
                    source.next_files_async(64, GLib.PRIORITY_LOW, cancellable, onBatch);
                };
                enumerator.next_files_async(64, GLib.PRIORITY_LOW, cancellable, onBatch);
            });
    });
}

async function findSensors(readFile, cancellable) {
    const read = async (directory, name) => (await readFile(directory.get_child(name), cancellable)).trim();
    const hwmon = Gio.File.new_for_path('/sys/class/hwmon');
    const sensors = [];
    for (const entry of await entries(hwmon, /^hwmon\d+$/, cancellable)) {
        const directory = hwmon.get_child(entry);
        const driver = await read(directory, 'name');
        if (!/^(coretemp|k10temp|zenpower|k8temp|cpu[_-]?thermal|soc[_-]?thermal)$/i.test(driver))
            continue;

        for (const name of await entries(directory, /^temp\d+_input$/, cancellable)) {
            const label = await read(directory, name.replace('_input', '_label'));
            const priority = /^Package|^Tdie$/i.test(label) ? 2 : /^Tctl$/i.test(label) ? 1 : 0;
            sensors.push({ file: directory.get_child(name), label: label || driver, priority });
        }
    }

    if (sensors.length) {
        const priority = Math.max(...sensors.map(sensor => sensor.priority));
        return sensors.filter(sensor => sensor.priority === priority);
    }

    const thermal = Gio.File.new_for_path('/sys/class/thermal');
    for (const entry of await entries(thermal, /^thermal_zone\d+$/, cancellable)) {
        const directory = thermal.get_child(entry);
        const label = await read(directory, 'type');
        if (/^(x86_pkg_temp|cpu([_-]\d+)?([_-](thermal|therm))?|soc[_-]thermal)$/i.test(label))
            sensors.push({ file: directory.get_child('temp'), label });
    }
    return sensors;
}

function hottest(sensors, readings) {
    let result = null;
    readings.forEach((text, index) => {
        if (!/^-?\d+$/.test(text.trim()))
            return;
        const value = Number(text) / 1000;
        if (value >= -50 && value <= 150 && (!result || value > result.value))
            result = { value, label: sensors[index].label };
    });
    return result;
}
