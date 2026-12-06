import { DateTime } from "luxon";
import type { Tuple } from "../../../types";
import { CelsiusToKelvin } from "../../../utils";
import { KPHtoMPSOrNull, OpenMeteoWeatherCodeToCondition } from "./common";
import type { ForecastData } from "../../../weather-data";

export interface OpenMeteoDailyWeather {
	/**
	 * ISO 8601 date, no timezone, e.g. 2021-06-01.
	 */
	time: Tuple<string, 16>;
	/**
	 * °C
	 */
	temperature_2m_max: Tuple<number, 16>;
	/**
	 * °C
	 */
	temperature_2m_min: Tuple<number, 16>;
	/**
	 * °C
	 */
	apparent_temperature_max: Tuple<number, 16>;
	/**
	 * °C
	 */
	apparent_temperature_min: Tuple<number, 16>;
	/**
	 * ISO 8601 time, no timezone, e.g. 12:00.
	 */
	sunrise: Tuple<string, 16>;
	/**
	 * ISO 8601 time, no timezone, e.g. 12:00.
	 */
	sunset: Tuple<string, 16>;
	weather_code: Tuple<number, 16>;
	uv_index_max: Tuple<number, 16>;
	/**
	 * km/h
	 */
	wind_speed_10m_max?: Tuple<number | null, 16>;
	/**
	 * km/h
	 */
	wind_gusts_10m_max?: Tuple<number | null, 16>;
	/**
	 * °
	 */
	wind_direction_10m_dominant?: Tuple<number | null, 16>;
}

export function OpenMeteoDailyWeatherToData(data: OpenMeteoDailyWeather, timezone: string): ForecastData[]  {
	const result: ForecastData[] = [];

	for (let i = 0; i < data.time.length; i++) {
		result.push({
			date: DateTime.fromISO(data.time[i], { zone: timezone }),
			temp_min: CelsiusToKelvin(data.temperature_2m_min[i]),
			temp_max: CelsiusToKelvin(data.temperature_2m_max[i]),
			condition: OpenMeteoWeatherCodeToCondition(data.weather_code[i], true),
			wind: {
				speed: KPHtoMPSOrNull(data.wind_speed_10m_max?.[i]),
				degree: data.wind_direction_10m_dominant?.[i] ?? null,
				gust: KPHtoMPSOrNull(data.wind_gusts_10m_max?.[i]),
			},
		});
	}

	return result;
}