import type { Config } from "../config";
import type { ForecastWind, HourlyForecastData, Precipitation, PrecipitationType } from "../weather-data";
import { CompassDirectionArrow, CompassDirectionText, GetHoursMinutes, MPStoUserUnits, WindSpeedUnitToText, _ } from "../utils";
import { DateTime } from "luxon";

/** How many hours ahead the precipitation outlook looks */
const OUTLOOK_HOURS = 12;
/** Chance (in %) from which an hour counts as wet */
const OUTLOOK_MIN_CHANCE = 50;
/** Volume (in mm) from which an hour counts as wet when the provider gives no chance */
const OUTLOOK_MIN_VOLUME = 0.2;

/**
 * Wind as short text in the user's units, like "↙ 14 km/h" (or "NE 14 km/h"
 * when wind direction is shown as text).
 * @returns null if there is no wind speed
 */
export function WindToUserText(wind: ForecastWind | undefined, config: Config): string | null {
	if (wind?.speed == null)
		return null;

	let text = MPStoUserUnits(wind.speed, config.WindSpeedUnit);
	const unit = WindSpeedUnitToText(config.WindSpeedUnit);
	if (unit != null)
		text += " " + unit;

	if (wind.degree != null) {
		const direction = config._displayWindAsText ? CompassDirectionText(wind.degree) : CompassDirectionArrow(wind.degree);
		text = direction + " " + text;
	}

	return text;
}

function IsWet(precipitation: Precipitation | undefined): boolean {
	if (precipitation == null || precipitation.type == "none" && precipitation.chance == null)
		return false;

	if (precipitation.chance != null)
		return precipitation.chance >= OUTLOOK_MIN_CHANCE && (precipitation.volume == null || precipitation.volume > 0);

	return (precipitation.volume ?? 0) >= OUTLOOK_MIN_VOLUME;
}

function StartsText(type: PrecipitationType, time: string): string {
	switch (type) {
		case "rain":
			return _("Rain likely from {time}", { time });
		case "snow":
			return _("Snow likely from {time}", { time });
		default:
			return _("Precipitation likely from {time}", { time });
	}
}

function EndsText(type: PrecipitationType, time: string): string {
	switch (type) {
		case "rain":
			return _("Rain until about {time}", { time });
		case "snow":
			return _("Snow until about {time}", { time });
		default:
			return _("Precipitation until about {time}", { time });
	}
}

function ContinuesText(type: PrecipitationType): string {
	switch (type) {
		case "rain":
			return _("Rain for the next few hours");
		case "snow":
			return _("Snow for the next few hours");
		default:
			return _("Precipitation for the next few hours");
	}
}

/**
 * A short line about rain or snow in the next hours, made from the hourly forecast,
 * like "Rain likely from 15:00 (70%)".
 * @returns null when no precipitation is expected or there is no hourly data
 */
export function PrecipitationOutlook(hours: HourlyForecastData[] | undefined, config: Config, tz: string, now: DateTime = DateTime.utc()): string | null {
	if (hours == null || hours.length == 0)
		return null;

	// Hours that have not ended yet, within the outlook window
	const upcoming = hours.filter(h => h.date.plus({ hours: 1 }) > now && h.date < now.plus({ hours: OUTLOOK_HOURS }));
	if (upcoming.length == 0)
		return null;

	const time = (date: DateTime) => GetHoursMinutes(date, config._show24Hours, tz);

	// Raining or snowing now: say when it stops
	if (IsWet(upcoming[0].precipitation)) {
		const type = upcoming[0].precipitation?.type ?? "none";
		const dry = upcoming.find(h => !IsWet(h.precipitation));
		return dry == null ? ContinuesText(type) : EndsText(type, time(dry.date));
	}

	const wet = upcoming.find(h => IsWet(h.precipitation));
	if (wet == null)
		return null;

	let text = StartsText(wet.precipitation?.type ?? "none", time(wet.date));
	const chance = wet.precipitation?.chance;
	if (chance != null)
		text += ` (${Math.round(chance / 10) * 10}%)`;
	return text;
}
