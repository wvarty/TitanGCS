/** The air there is now at a place, for the map (fog-layer.ts) and for a simulated vehicle's camera (sitl/camera). */
import { MercatorCoordinate } from 'maplibre-gl'
import { readField, useVehicles } from '../stores/vehicles.ts'
import { airFor, type AirNow } from './air.ts'
import { fogKind, haze } from './fog-setting.ts'
import { rainAt, useShownRain } from './shown-sky.ts'
import { nearest, weatherGrid, type Reading } from './weather.ts'
import { forecastOf } from './weather-source.ts'

/** the selected vehicle's place in Mercator's plane, if it has one */
export function vehiclePlace(): MercatorCoordinate | undefined {
  const { selected } = useVehicles.getState(), lat = readField('lat', selected), lng = readField('lng', selected)
  return lat && lng && Math.abs(lat) < 85 ? MercatorCoordinate.fromLngLat([lng, lat]) : undefined
}

/** One who asks for it now and then, some times a minute or more: it has the last that was said until there is newer. */
export class WeatherAir {
  #here: Reading | undefined
  /** `falls`: how hard it rains there, in mm/h, where that is known better than by what a map shows */
  at(place: { x: number; y: number } | undefined, falls?: number): AirNow {
    if (fogKind() !== 'Realtime' || !place) return airFor(haze())
    const { x, y } = place
    // kept for an hour, and shared with the clouds
    void forecastOf(weatherGrid(x, y, 0)).then((field) => { this.#here = nearest(field, x, y) ?? this.#here }, () => undefined)
    const here = this.#here, rain = falls ?? rainAt(useShownRain.getState().rain, x, y)
    // without a word of how far one sees there is still the rain
    return here?.visibility === undefined && !rain ? airFor(haze()) : airFor(haze(), { visibility: here?.visibility ?? Infinity, ground: here?.ground ?? 0, rain })
  }
}
