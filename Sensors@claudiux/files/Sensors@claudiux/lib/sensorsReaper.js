const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio; // Needed for file infos
//const Util = imports.misc.util;
const Signals = imports.signals;
const Cinnamon = imports.gi.Cinnamon;
const Extension = imports.ui.extension;

function _require(relPath) {
    if (Extension.getCurrentExtension) {
        var Me = Extension.getCurrentExtension();
        return Me.imports[relPath];
    } else {
        return require(relPath);
    }
}

var {find_program_in_path} = _require("./lib/findProgramInPath");
var Util = _require("./lib/util");

var {to_string} = _require("./lib/to-string");
var {readFileAsync} = _require("./lib/readFileAsync");

// A default low temperature to return when in d3cold
const d3cold_temperature = "35";

// Default sysfs mount point
const sysfs_mount_point = "/sys";

var {
  UUID,
  HOME_DIR,
  USER_DATA_DIR,
  APPLET_DIR,
  SCRIPTS_DIR,
  ICONS_DIR,
  NVIDIA_SMI_VERSION_REGEX,
  _,
  DEBUG,
  RELOAD,
  QUICK,
  log,
  logError,
  versionCompare
} = _require("./lib/constants");

var LOCAL_DATA = {
      "temps": {},
      "fans": {},
      "voltages": {},
      "intrusions": {},
      "currents": {},
      "ignored": {}
    };
/**
 * Class SensorsReaper
 */
var SensorsReaper = class SensorsReaper {
  constructor(applet, refresh_interval) {
    this.applet = applet;
    this.refresh_interval = refresh_interval; // seconds
    this.last_attempt_DateTime= undefined;  // the last time we checked sensors
    this.nvidia_cards = {};
    this.sensors_json_data = {};
    this.sensors_program = null;
    find_program_in_path("sensors").then((path) => {
      this.sensors_program = path;
      this.get_sensors_command();
    });

    // Support for the Nvidia System Management Interface (nvidia-smi)
    // The Nvidia System Management Interface docs are at
    //   https://developer.nvidia.com/system-management-interface
    // Note: The fan values are returned as a percentage instead of RPM
    //   so are not processed
    this.nvidia_smi_program = null;
    find_program_in_path("nvidia-smi").then((path) => {
      this.nvidia_smi_program = path;
      this.get_nvidia_smi_command();
    });

    this.in_fahrenheit = false;
    this.raw_data = {};
    this.data = {
      "temps": {},
      "fans": {},
      "voltages": {},
      "intrusions": {},
      "currents": {},
      "ignored": {}
    };
    this.isRunning = false;
  }

  get_sensors_command()  {
    if (this.sensors_command != undefined)
      return this.sensors_command;

    //this.sensors_program = find_program_in_path("sensors");

    if (this.sensors_program) {
      let sensors_version = this.applet.sensors_version;

      if (versionCompare(sensors_version, "3.6.0") >= 0) {
        this.sensors_command = this.sensors_program + " -j";
        this.sensors_is_json_compatible = true
      } else {
        this.sensors_command = this.sensors_program + " -u";
        this.sensors_is_json_compatible = false;
        let command = "%s -v".format(this.sensors_program);
        let subProcess = Util.spawnCommandLineAsyncIO(command, (stdout, stderr, exitCode) => {
          if (exitCode === 0) {
            let output = stdout;
            if (typeof stdout === "object") output = to_string(stdout);
            sensors_version = output.split(" ")[2];
            this.applet.sensors_version = sensors_version;
          }
          subProcess.send_signal(9);
        });
      }
      return this.sensors_command;
    } else {
      return undefined
    }
  }

  get_nvidia_smi_command() {
    if (this.nvidia_smi_command != undefined)
      return this.nvidia_smi_command;

    /*
      The 'nvidia-smi --version' command returns the version in the following format:
        NVIDIA-SMI version  : 550.107.02
        NVML version        : 550.107
        DRIVER version      : 550.107.02
        CUDA Version        : 12.4

      The command used here returns a list in headerless csv format with the following fields:
        GPU name, PCI bus id, and temperature in C
    */
    if (this.nvidia_smi_program) {
      let command = `${this.nvidia_smi_program} --version`;
      let subProcess = Util.spawnCommandLineAsyncIO(command,
        (stdout, stderr, exitCode) => {
          if (exitCode === 0) {
            let output = stdout;
            if (typeof stdout === "object")
              output = to_string(stdout);
            let versions = output.match(NVIDIA_SMI_VERSION_REGEX);
            let version =
              versions === null || versions.length === 0
                ? null
                : versions[0];
            // global.log(`Nvidia SMI version: ${version}`);
            if (versionCompare(version, "550.107.02") >= 0) {
              this.nvidia_smi_version = version;
              this.nvidia_smi_command =
                `${this.nvidia_smi_program} --format=csv,noheader --query-gpu=name,pci.bus_id,temperature.gpu,index`;
            }
            // Test the command because Nvidia doesn't guarantee backwards compatability
            let testProcess = Util.spawnCommandLineAsyncIO(this.nvidia_smi_command,
              (stdout, stderr, exitCode) => {
                if (exitCode != 0) {
                  global.logError(`Nvidia SMI call failed with code ${exitCode}: ${stdout}, ${stderr}`)
                  global.log(`Incompatible Nvidia SMI: ${this.nvidia_smi_program} v${this.nvidia_smi_version} `);
                  this.nvidia_smi_command = undefined;
                  this.nvidia_smi_program = undefined;
                  this.nvidia_smi_version = undefined;
                } else {
                  global.log(`Nvidia SMI v${this.nvidia_smi_version} command: ${this.nvidia_smi_command}`);
                  //global.log(`Searching Nvidia power state`);

                  // Gather all Nvidia cards data
                  let lines = stdout.split('\n');
                  lines.forEach((element) => {
                    if(element.indexOf(",") > -1) {
                      try {

                        const nvidia_information = element.split(', ');
                        const nvidia_bus_id = nvidia_information[1];
                        const nvidia_sysfs_path = `${sysfs_mount_point}/bus/pci/devices/${nvidia_bus_id.replace(/^0{8}/, "0000").toLowerCase()}/power_state`;
                        const nvidia_device_name = nvidia_information[0];
                        const nvidia_device_id = nvidia_information[3]

                        // Add card
                        this.nvidia_cards[nvidia_device_id] = {
                          "bus_id": nvidia_bus_id,
                          "name": nvidia_device_name
                        }

                        // Check if we can find the power_state interface for the card
                        if (GLib.file_test(nvidia_sysfs_path, GLib.FileTest.EXISTS)) {
                          global.log(`Found Nvidia power state on ${nvidia_sysfs_path}, device name ${nvidia_device_name}, bus id ${nvidia_bus_id}`)
                          this.nvidia_cards[nvidia_device_id]["sysfs"] = Gio.File.new_for_path(nvidia_sysfs_path)
                        }
                        else {
                          global.logError(`Could not find power_state handle or information for Nvidia card at ${nvidia_sysfs_path}, is sysfs mounted on ${sysfs_mount_point}?`)
                        }
                      }
                      catch (e) {
                        global.logError(`Could not parse sysfs path for Nvidia power state: ${e}`)
                      }
                    }
                  });
                }
                testProcess.send_signal(9);
              });
            subProcess.send_signal(9);
          }
        });

      return this.nvidia_smi_command;
    } else {
      return undefined;
    }
  }

  reap_sensors(hide_zero_temp=0, hide_zero_fan=0, hide_zero_voltage=0) {
    if (this.isRunning) return;
    this.isRunning = true;
    this.hide_zero_temp = hide_zero_temp;
    this.hide_zero_fan = hide_zero_fan;
    this.hide_zero_voltage = hide_zero_voltage;
    //if (this.in_fahrenheit)
      //command += " -f"; // The -f option of sensors is full of bugs !!!

    const XDG_RUNTIME_DIR = GLib.getenv("XDG_RUNTIME_DIR");
    const SENSORS_DIR = `${XDG_RUNTIME_DIR}/Sensors`;
    const SENSORS_DATA=`${SENSORS_DIR}/sensors.txt`;
    if (GLib.file_test(SENSORS_DATA, GLib.FileTest.EXISTS)) {
      readFileAsync(SENSORS_DATA).then( (contents) => {
        let _contents = contents.replace(/\,\n\s+\}/g, "}"); // Avoids errors in json formatted data.
        this._sensors_reaped(_contents);
        GLib.free(_contents);
      });
    } else {
      if (this.sensors_command != undefined) {
        let subProcess = Util.spawnCommandLineAsyncIO(this.sensors_command, (stdout, stderr, exitCode) => {
          if (exitCode === 0) {
            if (this.sensors_is_json_compatible)
              this._sensors_reaped(stdout);
            else
              this._sensors_reaped(convert_to_json(stdout));
          } else {
            this.isRunning = false;
          }
          subProcess.send_signal(9);
        });
      } else {
        // The sensors program isn't resolved yet (or isn't installed): try again on the next loop.
        this.isRunning = false;
      }
    }

  }

  get_nvidia_smi_data(id, results) {
    return new Promise((resolve, reject) => {
      let subProcess = Util.spawnCommandLineAsyncIO(
        `${this.nvidia_smi_command} -i ${id}`,
        (stdout, stderr, exitCode) => {
          try {
            if (exitCode === 0) {
              let output = stdout
                .replaceAll(", ", ",")
                .replaceAll("\r", "")
                .replaceAll(" %", "");

              if (output.endsWith("\n"))
                output = output.substring(0, output.length - 1);

              let lines = output.split("\n");

              lines.forEach(element => {
                let values = element.split(",");

                results[values[1]] = {
                  "Adapter": values[0],
                  "temp1": {
                    "temp1_input": values[2]
                  }
                };
              });
              resolve(results);
            } else {
              const error = new Error(
                `Nvidia SMI call failed with code ${exitCode}: ${stdout}, ${stderr}`
              );
              reject(error);
            }
          } catch (e) {
            reject(e);
          } finally {
            subProcess.send_signal(9);
          }
        }
      );
    });
  }

  reap_nvidia_smi(no_check_gpu_if_d3cold=0) {
    let results = {};

    if (this.nvidia_smi_command != undefined) {

      if (this.nvidia_cards != null) {

          Promise.all(Object.keys(this.nvidia_cards).map((id) => {

            return new Promise((resolve, reject) => {

              // Don't bother Nvidia card if in d3cold state
              // and we can check the power state of the card
              if(no_check_gpu_if_d3cold == 1 && "sysfs" in this.nvidia_cards[id]) {
                readFileAsync(this.nvidia_cards[id].sysfs).then((power_state) => {
                  if (power_state.startsWith("D3cold")) {
                    results[this.nvidia_cards[id].bus_id] = {
                      "Adapter": this.nvidia_cards[id].name,
                      "temp1": {
                        "temp1_input": d3cold_temperature
                      }
                    }
                    global.log(`Adapter ${this.nvidia_cards[id].name} in D3cold state, returning a default low temperature of ${d3cold_temperature}`)
                    resolve();
                  }
                  else {
                    //global.log(`${this.nvidia_cards[id].name} is active, retrieve its state`);
                    this.get_nvidia_smi_data(id, results).then(() => {
                      resolve();
                    }).catch((error) => {
                      reject(`Error ${error} while retrieving data from adapter ${this.nvidia_cards[id].name}`);
                    });
                  }
                }).catch((error) => {
                  reject(`Error ${error} while reading sysfs for adapter ${this.nvidia_cards[id].name}`);
                })
              }
              else {
                // Just retrieve data from card
                this.get_nvidia_smi_data(id, results).then(() => {
                  resolve();
                }).catch((error) => {
                  reject(`Error ${error} while retrieving data from adapter ${this.nvidia_cards[id].name}`);
                });
              }
            });
          })).then(() => {
            this._sensors_reaped(JSON.stringify(results), true);
          }).catch((error) => {
            global.logError(`ERROR ${error}`);
          });

        }

      }
  }

  async _sensors_reaped(output, fromNvidia = false) {
    if (typeof(output) === "string")
      output = output.replace(/,\n.*}/g, "\n\t}").replace(/NaN/g, "null");
    this.raw_data = JSON.parse(output);
    //~ log("this.raw_data: "+JSON.stringify(this.raw_data, null, "\t"), true);
    // LOCAL_DATA = {
      // "temps": {},
      // "fans": {},
      // "voltages": {},
      // "intrusions": {}
    // };

    // CUSTOMS BEGIN //
    //~ let customs = this.applet.custom_sensors;
    //~ for (let cs of customs) {
      //~ if (cs.sensor_type.length > 0 && cs.shown_name.length > 0 && cs.sysfile.length > 0) {
        //~ // log("type: "+cs.sensor_type+"; name: "+cs.shown_name+"; file: "+cs.sysfile, true);
        //~ switch (cs.sensor_type) {
          //~ case "temperature":
            //~ await Cinnamon.get_file_contents_utf8(cs.sysfile, Lang.bind(this, function(utf8_contents) {
              //~ let cs_value = utf8_contents.split("\n")[0];
              //~ if (cs_value && cs['user_formula'] && cs['user_formula'].length> 0) {
                //~ cs_value = 1.0*eval(cs["user_formula"].replace(/\$/g, cs_value));
              //~ }
              //~ let custom_name = "CUSTOM: "+cs.shown_name;
              //~ // log("cs_value: "+cs_value, true);
              //~ LOCAL_DATA["temps"][custom_name] = {};
              //~ LOCAL_DATA["temps"][custom_name]["input"] = 1.0*cs_value;
              //~ if (cs.high_by_user)
                //~ LOCAL_DATA["temps"][custom_name]["high"] = 1.0*cs.high_by_user;
              //~ if (cs.crit_by_user) {
                //~ LOCAL_DATA["temps"][custom_name]["crit"] = 1.0*cs.crit_by_user;
                //~ LOCAL_DATA["temps"][custom_name]["crit_alarm"] = 0;
              //~ }

              //~ this.raw_data[custom_name] = {};
              //~ this.raw_data[custom_name]["Adapter"]  = "CUSTOM";
              //~ this.raw_data[custom_name][""+cs.shown_name] = LOCAL_DATA["temps"][custom_name];


              //~ // this.applet.temp_sensors["custom_"+cs.shown_name] = {
                //~ // "sensor": "custom_"+cs.shown_name,
                //~ // "show_in_panel": cs.show_in_panel,
                //~ // "show_in_tooltip": cs.show_in_tooltip,
                //~ // "shown_name": cs.shown_name,
                //~ // "high_by_user": cs.high_by_user,
                //~ // "crit_by_user": cs.crit_by_user,
                //~ // "user_formula": cs.user_formula
              //~ // };
              //~ // log("CUSTOM: "+JSON.stringify(this.applet.temp_sensors["custom_"+cs.shown_name], null, "\t"), true);
            //~ }));

            //~ break;
          //~ case "fan":

            //~ break;
          //~ case "voltage":

            //~ break;
          //~ case "intrusion":

            //~ break;
        //~ }
      //~ }
    //~ }
    // log("LOCAL_DATA[temps]: " + JSON.stringify(LOCAL_DATA["temps"], null, "\t"), true);
    // CUSTOMS END //

    let chips = Object.keys(this.raw_data);
    // HID addresses can change between samples. A separate nvidia-smi update
    // must not clear the most recent lm-sensors readings.
    if (!fromNvidia) {
      for (let readings of Object.values(LOCAL_DATA)) {
        for (let name of Object.keys(readings)) {
          if (name.startsWith("HID adapter ")) delete readings[name];
        }
      }
      this.hidChips = chips.filter(chip => this.raw_data[chip].Adapter === "HID adapter");
    }
    var adapter = "";
    for (let chip of chips) {
      let features = Object.keys(this.raw_data[chip]);

      if (features.length <= 1)
        continue;

      var complete_name = "";

      for (let feature of features) {
        var feature_dico = {};
        var type_of_feature = "";

        if (feature == "Adapter") {
          adapter = this.raw_data[chip]["Adapter"];
          complete_name = adapter + " " + chip;
          continue;
        }

        let subfeatures =  Object.keys(this.raw_data[chip][feature]);
        var subfeature_name = "";
        for (let subfeature of subfeatures) {
          let subfeat = subfeature;
          subfeature_name = subfeat.substring(subfeature.indexOf("_")+1);

          if (subfeat.startsWith("fan")) {
            if  (type_of_feature.length === 0 &&
                (!this.hide_zero_fan ||
                  (subfeat.endsWith("input") && this.raw_data[chip][feature][subfeat] >= 0)
                )
            ) {
              type_of_feature = "fans";
            }
          } else if (subfeat.startsWith("temp")) {
            if  (type_of_feature.length === 0 &&
                (!this.hide_zero_temp ||
                  (subfeat.endsWith("input") && this.raw_data[chip][feature][subfeat] > 0)
                )
            ) {
              type_of_feature = "temps";
            }
          } else if (subfeat.startsWith("intrusion")) {
            if  (type_of_feature.length === 0) {
              type_of_feature = "intrusions";
            }
          } else if (subfeat.startsWith("in")) {
            if  (type_of_feature.length === 0 &&
                (!this.hide_zero_voltage ||
                  (subfeat.endsWith("input") && this.raw_data[chip][feature][subfeat] > 0)
                )
            ) {
              type_of_feature = "voltages";
            }
          } else if (subfeat.startsWith("curr")) {
            if  (type_of_feature.length === 0 &&
                (!this.hide_zero_voltage ||
                  (subfeat.endsWith("input") && this.raw_data[chip][feature][subfeat] > 0)
                )
            ) {
              type_of_feature = "currents";
            }
          } else {
            type_of_feature = "ignored";
            continue
          }
          if (type_of_feature != "ignored")
            feature_dico[subfeature_name] = this.raw_data[chip][feature][subfeat];
        }

        subfeatures = null;

        if (type_of_feature.length > 0) {
          LOCAL_DATA[type_of_feature][complete_name + ": " + feature] = feature_dico;
          type_of_feature = null;
          feature_dico = null;
        }
      }
      complete_name = null;
      //Util.unref(features)
      features = null;
    }

    //~ log("LOCAL_DATA[temps]: " + JSON.stringify(LOCAL_DATA["temps"], null, "\t"), true);
    this.data = LOCAL_DATA;
    //~ LOCAL_DATA = null;
    chips = null;
    adapter = null;
    this.isRunning = false;
    this.emit("sensors-data-available");
  }

  get_sensors_data() {
    if (this.hidChips && this.hidChips.length) return this.data_from_hid_chip();
    return this.data;
  }

  data_from_hid_chip() {
    // Match only a single saved and live device of the same model on the
    // same bus. Keep the real address in reports and the saved keys in settings.
    let data = Object.assign({}, this.data);
    for (let chip of this.hidChips) {
      let match = chip.match(/^([^:]+-hid-\d+-)[0-9a-f]+$/i);
      if (!match || this.hidChips.some(other => other !== chip && other.startsWith(match[1]))) continue;

      let prefix = "HID adapter " + match[1];
      let selected = new Set();
      let unselected = new Set();
      for (let list of Object.values(this.applet.sensors_list)) {
        for (let {sensor, show_in_panel, show_in_tooltip} of list.get_value()) {
          if (typeof sensor !== "string" || !sensor.startsWith(prefix)) continue;
          let address = sensor.slice(prefix.length).match(/^[0-9a-f]+(?=: )/i);
          let addresses = show_in_panel || show_in_tooltip ? selected : unselected;
          if (address) addresses.add(prefix + address[0]);
        }
      }
      // Ignore unchecked rows added by refresh unless all sensors are hidden.
      let saved = selected.size ? selected : unselected;
      let live = "HID adapter " + chip;
      if (saved.size !== 1 || saved.has(live)) continue;

      let [previous] = saved;
      for (let type of Object.keys(this.applet.sensors_list)) {
        for (let name of Object.keys(data[type])) {
          if (!name.startsWith(live + ": ")) continue;
          let reading = data[type][name];
          if (data[type] === this.data[type]) data[type] = Object.assign({}, data[type]);
          delete data[type][name];
          // Disconnected channels can have an offset but no reading.
          if (reading[type === "intrusions" ? "alarm" : "input"] != null)
            data[type][previous + name.slice(live.length)] = reading;
        }
      }
    }
    return data;
  }

  get_sensors_data_formatted_text() {
    return JSON.stringify(this.data, null, "\t");
  }

  set_fahrenheit(fahrenheit=true) {
    this.in_fahrenheit = fahrenheit
  }

  set_celsius(celsius=true) {
    this.in_fahrenheit = !celsius
  }

  set_refresh_interval(interval_in_seconds) {
    this.refresh_interval = interval_in_seconds;
  }

  get_refresh_interval() {
    return this.refresh_interval
  }

  get_refresh_interval_ms() {
    return 1000 * this.refresh_interval
  }
}

function convert_to_json(raw) {
  let ret = {};
  let lines = raw.split("\n");

  var new_chip = true;
  var chip = "";
  var feature = "";
  //~ var subfeature_numbers = {};
  for (let line of lines) {
    if (line.trim().length === 0) {
      new_chip = true;
      continue;
    }
    if (new_chip) {
      //~ chip = line.trim();
      chip = line;
      ret[chip] = {};
      new_chip = false;
      continue;
    }
    if (line.startsWith("Adapter:")) {
      ret[chip]["Adapter"] = line.split(": ")[1];
      continue;
    }
    if (line.startsWith("  ")) {
      //~ let [subfeature, value] = line.trim().split(": ");
      let [subfeature, value] = line.split(": ");
      ret[chip][feature][subfeature] = (value*1000/1000).toFixed(3);
      continue;
    }
    feature = line.split(":")[0];
    ret[chip][feature] = {};
  }
  lines = null;
  ret = JSON.stringify(ret, null, "\t");
  log(ret);
  return ret;
}

Signals.addSignalMethods(SensorsReaper.prototype);
if (!Extension.getCurrentExtension) {
  module.exports = {SensorsReaper}
}
