import { DateTime } from "luxon";
import { getPosition, getTimes } from "suncalc";
import { Services } from "../config";
import type { ErrorResponse } from "../lib/httpLib";
import { HttpLib } from "../lib/httpLib";
import { ErrorHandler } from "../lib/services/error_handler";
import type { Condition, ForecastData, HourlyForecastData, PrecipitationType, WeatherData } from "../weather-data";
import { CelsiusToKelvin, mode, _ } from "../utils";
import { ProviderErrorCode, type LocationData, type WeatherProvider } from "../types";

/** Docs: https://opendata.smhi.se/metfcst/snow1gv1/ */
export class SMHI implements WeatherProvider<Services.SMHI> {
	public readonly needsApiKey: boolean = false;
	public readonly prettyName: string = _("SMHI Sweden");
	public readonly name = Services.SMHI;
	public readonly maxForecastSupport: number = 10;
	public readonly maxHourlyForecastSupport: number = 48;
	public readonly website: string = "https://www.smhi.se/";
	public readonly remainingCalls: number | null = null;
	public readonly supportHourlyPrecipChance = true;
	public readonly supportHourlyPrecipVolume = true;
	public readonly locationType = "coordinates";

	private readonly baseUrl = "https://opendata-download-metfcst.smhi.se/api/category/snow1g/version/1/geotype/point";

	public async GetWeather(loc: LocationData, cancellable: imports.gi.Gio.Cancellable): Promise<WeatherData | null> {
		const payload = await HttpLib.Instance.LoadJsonSimple<SMHIPayload>({
			// More than 6 decimals results in a 404
			url: `${this.baseUrl}/lon/${loc.lon.toFixed(6)}/lat/${loc.lat.toFixed(6)}/data.json`,
			cancellable,
			HandleError: this.HandleError
		});

		if (payload == null)
			return null;

		return this.ParseWeather(payload, loc);
	}

	public ValidConfiguration(): ProviderErrorCode {
		return ProviderErrorCode.OK;
	}

	private ParseWeather(payload: SMHIPayload, loc: LocationData): WeatherData | null {
		const currentHour = DateTime.now().setZone(loc.timeZone).startOf("hour");
		const steps: Step[] = payload.timeSeries
			.map(x => ({
				...x.data,
				date: DateTime.fromISO(x.time, { zone: loc.timeZone }),
				start: DateTime.fromISO(x.intervalParametersStartTime, { zone: loc.timeZone })
			}))
			.filter(x => x.date >= currentHour);

		if (steps.length == 0)
			return null;

		const current = steps[0];
		const sunTimes = getTimes(new Date(), loc.lat, loc.lon);
		const sunrise = DateTime.fromJSDate(sunTimes.sunrise, { zone: loc.timeZone });
		const sunset = DateTime.fromJSDate(sunTimes.sunset, { zone: loc.timeZone });

		return {
			date: DateTime.fromISO(payload.createdTime, { zone: loc.timeZone }),
			coord: {
				lat: loc.lat,
				lon: loc.lon
			},
			location: {
				city: loc.city,
				country: loc.country,
				timeZone: loc.timeZone
			},
			// There is no sunrise or sunset during polar night and midnight sun
			sunrise: sunrise.isValid ? sunrise : null,
			sunset: sunset.isValid ? sunset : null,
			wind: {
				speed: ValueOrNull(current.wind_speed),
				degree: ValueOrNull(current.wind_from_direction)
			},
			temperature: CelsiusToKelvin(ValueOrNull(current.air_temperature)),
			pressure: ValueOrNull(current.air_pressure_at_mean_sea_level),
			humidity: ValueOrNull(current.relative_humidity),
			dewPoint: null,
			uvIndex: null,
			condition: this.ResolveCondition(current.symbol_code, IsDark(current.date, loc)),
			forecasts: this.ParseForecasts(steps),
			hourlyForecasts: this.ParseHourlyForecasts(steps, loc)
		};
	}

	private ParseForecasts(steps: Step[]): ForecastData[] {
		const days: Map<string, Step[]> = new Map();
		for (const step of steps) {
			const key = step.date.toISODate();
			days.set(key, [...(days.get(key) ?? []), step]);
		}

		return [...days.values()].map(day => {
			const temps = day.map(x => x.air_temperature).filter(x => ValueOrNull(x) != null);
			const symbols = day.map(x => x.symbol_code);
			// 8 and above are all precipitation or thunder, those take priority
			const wetSymbols = symbols.filter(x => x >= 8 && x != MISSING_VALUE);

			return {
				date: day[0].date.set({ hour: 12 }),
				temp_min: temps.length > 0 ? CelsiusToKelvin(Math.min(...temps)) : null,
				temp_max: temps.length > 0 ? CelsiusToKelvin(Math.max(...temps)) : null,
				condition: this.ResolveCondition(mode(wetSymbols.length > 0 ? wetSymbols : symbols), false)
			};
		});
	}

	private ParseHourlyForecasts(steps: Step[], loc: LocationData): HourlyForecastData[] {
		return steps
			// Steps get longer (3, 6, 12 hours) later in the forecast
			.filter(x => x.date.diff(x.start).as("hours") == 1)
			.map(x => {
				const type = this.ResolvePrecipitationType(x.predominant_precipitation_type_at_surface);
				return {
					date: x.date,
					temp: CelsiusToKelvin(ValueOrNull(x.air_temperature)),
					condition: this.ResolveCondition(x.symbol_code, IsDark(x.date, loc)),
					precipitation: type == "none" ? undefined : {
						type,
						// symbol_code follows the median, not the mean
						volume: ValueOrNull(x.precipitation_amount_median) ?? undefined,
						chance: ValueOrNull(x.probability_of_precipitation) ?? undefined
					}
				};
			});
	}

	private HandleError = (message: ErrorResponse): boolean => {
		// Documented as 400, but the API returns 404 in practice
		if (message.ErrorData.code == 400 || message.ErrorData.code == 404) {
			ErrorHandler.Instance.PostError({
				detail: "location not covered",
				message: _("Please select a different provider or location"),
				userError: true,
				type: "hard"
			});
			return false;
		}
		return true;
	}

	private ResolvePrecipitationType(type: number): PrecipitationType {
		switch (type) {
			case 1:  // Rain
			case 2:  // Thunderstorm
			case 11: // Drizzle
				return "rain";
			case 3:  // Freezing rain
			case 12: // Freezing drizzle
				return "freezing rain";
			case 5:  // Snow
			case 6:  // Wet snow
				return "snow";
			case 4:  // Mixed/ice
			case 7:  // Rain and snow
			case 8:  // Ice pellets
			case 9:  // Graupel
			case 10: // Hail
				return "ice pellets";
			default:
				return "none";
		}
	}

	private ResolveCondition(symbol: number, isNight: boolean): Condition {
		const rainShowers: Pick<Condition, "main" | "customIcon" | "icons"> = {
			main: _("Rain showers"),
			customIcon: isNight ? "night-alt-showers-symbolic" : "day-showers-symbolic",
			icons: isNight ? ["weather-showers-night", "weather-showers", "weather-rain"] : ["weather-showers-day", "weather-showers", "weather-rain"]
		};
		const sleetShowers: typeof rainShowers = {
			main: _("Sleet showers"),
			customIcon: isNight ? "night-alt-sleet-symbolic" : "day-sleet-symbolic",
			icons: ["weather-snow-rain", "weather-freezing-rain", "weather-snow"]
		};
		const snowShowers: typeof rainShowers = {
			main: _("Snow showers"),
			customIcon: isNight ? "night-alt-snow-symbolic" : "day-snow-symbolic",
			icons: isNight ? ["weather-snow-night", "weather-snow"] : ["weather-snow-day", "weather-snow"]
		};
		const rain: typeof rainShowers = {
			main: _("Rain"),
			customIcon: "rain-symbolic",
			icons: ["weather-rain", "weather-showers", "weather-freezing-rain"]
		};
		const sleet: typeof rainShowers = {
			main: _("Sleet"),
			customIcon: "sleet-symbolic",
			icons: ["weather-snow-rain", "weather-freezing-rain", "weather-snow"]
		};
		const snow: typeof rainShowers = {
			main: _("Snow"),
			customIcon: "snow-symbolic",
			icons: ["weather-snow"]
		};

		switch (symbol) {
			case 1:  // Clear sky
				return {
					main: _("Clear"),
					description: _("Clear"),
					customIcon: isNight ? "night-clear-symbolic" : "day-sunny-symbolic",
					icons: isNight ? ["weather-clear-night"] : ["weather-clear"]
				};
			case 2:  // Nearly clear sky
				return {
					main: _("Mostly clear"),
					description: _("Mostly clear"),
					customIcon: isNight ? "night-alt-partly-cloudy-symbolic" : "day-cloudy-symbolic",
					icons: isNight ? ["weather-few-clouds-night", "weather-clear-night"] : ["weather-few-clouds", "weather-clear"]
				};
			case 3:  // Variable cloudiness
			case 4:  // Halfclear sky
				return {
					main: _("Partly cloudy"),
					description: _("Partly cloudy"),
					customIcon: isNight ? "night-alt-cloudy-symbolic" : "day-cloudy-symbolic",
					icons: isNight ? ["weather-clouds-night", "weather-few-clouds-night"] : ["weather-clouds", "weather-few-clouds"]
				};
			case 5:  // Cloudy sky
				return {
					main: _("Cloudy"),
					description: _("Cloudy"),
					customIcon: "cloudy-symbolic",
					icons: ["weather-many-clouds", "weather-overcast", "weather-clouds"]
				};
			case 6:
				return {
					main: _("Overcast"),
					description: _("Overcast"),
					customIcon: "cloudy-symbolic",
					icons: ["weather-overcast", "weather-many-clouds", "weather-clouds"]
				};
			case 7:
				return {
					main: _("Fog"),
					description: _("Fog"),
					customIcon: "fog-symbolic",
					icons: ["weather-fog"]
				};
			case 8:
				return { ...rainShowers, description: _("Light rain showers") };
			case 9:
				return { ...rainShowers, description: _("Moderate rain showers") };
			case 10:
				return { ...rainShowers, description: _("Heavy rain showers") };
			case 11: // Thunderstorm
			case 21: // Thunder
				return {
					main: _("Thunderstorm"),
					description: _("Thunderstorm"),
					customIcon: "thunderstorm-symbolic",
					icons: ["weather-storm"]
				};
			case 12:
				return { ...sleetShowers, description: _("Light sleet showers") };
			case 13: // Moderate
				return { ...sleetShowers, description: _("Sleet showers") };
			case 14:
				return { ...sleetShowers, description: _("Heavy sleet showers") };
			case 15:
				return { ...snowShowers, description: _("Light snow showers") };
			case 16: // Moderate
				return { ...snowShowers, description: _("Snow showers") };
			case 17:
				return { ...snowShowers, description: _("Heavy snow showers") };
			case 18:
				return { ...rain, description: _("Light rain") };
			case 19:
				return { ...rain, description: _("Moderate rain") };
			case 20:
				return { ...rain, description: _("Heavy rain") };
			case 22:
				return { ...sleet, description: _("Light sleet") };
			case 23: // Moderate
				return { ...sleet, description: _("Sleet") };
			case 24:
				return { ...sleet, description: _("Heavy sleet") };
			case 25:
				return { ...snow, description: _("Light snow") };
			case 26:
				return { ...snow, description: _("Moderate snow") };
			case 27:
				return { ...snow, description: _("Heavy snow") };
			default:
				return {
					main: _("Unknown"),
					description: _("Unknown"),
					customIcon: "cloud-refresh-symbolic",
					icons: ["weather-severe-alert"]
				};
		}
	}
}

const MISSING_VALUE = 9999;

function ValueOrNull(value: number | undefined): number | null {
	return value == null || value == MISSING_VALUE ? null : value;
}

/** Uses the sun's altitude, because sunrise and sunset do not exist all year round in northern Sweden. */
function IsDark(date: DateTime, loc: LocationData): boolean {
	// -0.833 degrees is the altitude at sunrise and sunset
	return getPosition(date.toJSDate(), loc.lat, loc.lon).altitude < -0.833 * Math.PI / 180;
}

type Step = SMHIData & { date: DateTime, start: DateTime };

interface SMHIPayload {
	/** ISO string, UTC */
	createdTime: string;
	timeSeries: {
		/** ISO string, UTC. Valid time, and the end of the interval for precipitation */
		time: string;
		/** ISO string, UTC */
		intervalParametersStartTime: string;
		data: SMHIData;
	}[];
}

/** Only the parameters we use. 9999 means missing value. */
interface SMHIData {
	/** C */
	air_temperature: number;
	/** degrees */
	wind_from_direction: number;
	/** m/s */
	wind_speed: number;
	/** % */
	relative_humidity: number;
	/** hPa */
	air_pressure_at_mean_sea_level: number;
	/** mm, sum for the interval */
	precipitation_amount_median: number;
	/** % */
	probability_of_precipitation: number;
	predominant_precipitation_type_at_surface: number;
	/** 1-27 */
	symbol_code: number;
}
