import type { main as weatherMain } from "./applet";
import type { WeatherApplet } from "./main";
import type { Metadata } from "./types";

interface WeatherModule {
	weatherApplet: { main: typeof weatherMain };
}

interface ExtensionModule {
	getCurrentExtension?: () => { imports?: { "weather-applet": WeatherModule } } | null;
}

declare function __non_webpack_require__(path: string): WeatherModule;

const Extension = imports.ui.extension as typeof imports.ui.extension & ExtensionModule;

function loadWeatherApplet(): WeatherModule["weatherApplet"] {
	if (typeof Extension.getCurrentExtension === "function") {
		const extension = Extension.getCurrentExtension();
		if (extension && extension.imports) {
			return extension.imports["weather-applet"].weatherApplet;
		}
	}
	return __non_webpack_require__("./weather-applet").weatherApplet;
}

const weatherApplet = loadWeatherApplet();

export function main(metadata: Metadata, orientation: imports.gi.St.Side, panelHeight: number, instanceId: number): WeatherApplet {
	return weatherApplet.main(metadata, orientation, panelHeight, instanceId);
}
