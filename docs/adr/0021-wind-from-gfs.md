# 0021. Wind from NOAA's GFS

Status: accepted, 2026-12-28.

The wind on the map is that of NOAA's GFS model, all of the world at one height at a time, read straight from its files on Amazon's Open Data (https://registry.opendata.aws/noaa-gfs-bdp-pds/).

**Why:** Open-Meteo counts each place asked for and refuses after 10 000 a day, so a view had 9 or 25 places, at 10 m: too few for the swirls and fronts between them. GFS is in the public domain, needs no key and has no quota that we know of.

**How:** each file has an index that says where a field is, and only that piece is asked for. There is a place every 0.25 degrees (28 km), some 1 to 2 MB a height, for every hour. It is kept on the disk. No location is sent: it is always the whole world.

**The format** is GRIB2. `packages/core/src/weather/grib2.ts` reads what GFS uses of it, tested against ECMWF's ecCodes; no library is added.

**Heights:** 10 m and 100 m are over the ground. 500, 800, 1500, 3000, 5500, 9000 and 12000 m are the pressure levels 950, 925, 850, 700, 500, 300 and 200 hPa, over the sea, whose height varies with the weather by some hundreds of meters.

**Clouds:** the same files say how high the clouds are, and how much cloud there is where no satellite sees: toward the poles, and where a satellite's picture ends.

The slant of the rain is still by Open-Meteo's wind, which comes with the rain it forecasts. So does how far one sees, which is what Fog / haze goes by at Realtime.
