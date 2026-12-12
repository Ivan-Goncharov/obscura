import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CITIES_ARCHIVE =
  'https://download.geonames.org/export/dump/cities500.zip';
const DATA_FILENAME = 'cities500.txt';
const EARTH_RADIUS_KM = 6371;
const MAX_DISTANCE_KM = 20;
const IGNORED_FEATURE_CODES = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLX']);

type Vector = readonly [number, number, number];

export interface Coordinates {
  readonly lat: number;
  readonly lon: number;
}

interface Place {
  readonly location: string;
  readonly vector: Vector;
}

interface NearbyPlace {
  readonly location: string;
  readonly distanceKm: number;
}

export function coordinates(
  lat: unknown,
  lon: unknown,
): Coordinates | undefined {
  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    Math.abs(lat) > 90 ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon) ||
    Math.abs(lon) > 180
  ) {
    return undefined;
  }
  return { lat, lon };
}

function unitVector({ lat, lon }: Coordinates): Vector {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), cosPhi * Math.sin(lambda), Math.sin(phi)];
}

function parsePlaces(data: string): Place[] {
  const countryNames = new Intl.DisplayNames('en', {
    type: 'region',
    fallback: 'none',
  });
  const places: Place[] = [];
  for (const line of data.split('\n')) {
    // GeoNames geoname export: name, ASCII name, latitude/longitude, feature class, country code.
    const [
      ,
      name,
      asciiName,
      ,
      latitude,
      longitude,
      featureClass,
      featureCode,
      countryCode,
    ] = line.split('\t', 9);
    if (
      featureClass !== 'P' ||
      !featureCode ||
      IGNORED_FEATURE_CODES.has(featureCode) ||
      !latitude ||
      !longitude ||
      !countryCode
    )
      continue;
    const point = coordinates(Number(latitude), Number(longitude));
    const city = asciiName?.trim() || name?.trim();
    const country = /^[A-Z]{2}$/.test(countryCode)
      ? countryNames.of(countryCode)
      : undefined;
    if (point && city && country) {
      places.push({
        location: `${city}, ${country}`,
        vector: unitVector(point),
      });
    }
  }
  if (places.length === 0)
    throw new Error('No populated places found in the GeoNames data.');
  return places;
}

function nearestPlace(
  places: readonly Place[],
  point: Coordinates,
): NearbyPlace | undefined {
  const [x, y, z] = unitVector(point);
  let nearest: Place | undefined;
  let minDistanceSquared =
    (2 * Math.sin(MAX_DISTANCE_KM / EARTH_RADIUS_KM / 2)) ** 2;
  for (const place of places) {
    const [px, py, pz] = place.vector;
    const distanceSquared = (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2;
    if (distanceSquared <= minDistanceSquared) {
      nearest = place;
      minDistanceSquared = distanceSquared;
    }
  }
  if (!nearest) return undefined;
  const distanceKm =
    2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(minDistanceSquared) / 2);
  return { location: nearest.location, distanceKm };
}

async function downloadPlaces(dataPath: string): Promise<Place[]> {
  console.log('Downloading the GeoNames cities500 dataset for local lookups…');
  const directory = dirname(dataPath);
  await mkdir(directory, { recursive: true });
  const stagingDir = await mkdtemp(join(directory, 'download-'));
  try {
    const response = await fetch(CITIES_ARCHIVE, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok)
      throw new Error(`GeoNames returned HTTP ${String(response.status)}.`);
    const archive = join(stagingDir, 'cities500.zip');
    await writeFile(archive, new Uint8Array(await response.arrayBuffer()));
    const { stdout } = await execFileAsync(
      'unzip',
      ['-p', archive, DATA_FILENAME],
      {
        encoding: 'utf8',
        maxBuffer: 128 * 1024 * 1024,
      },
    );
    const places = parsePlaces(stdout);
    const tsv = join(stagingDir, DATA_FILENAME);
    await writeFile(tsv, stdout, 'utf8');
    await rename(tsv, dataPath);
    return places;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not download or extract GeoNames data. Use --cities <path-to-cities500.txt>. ${detail}`,
      { cause: error },
    );
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

export async function loadGeocoder(projectRoot: string, localFile?: string) {
  const dataPath =
    localFile ?? resolve(projectRoot, '.cache', 'geonames', DATA_FILENAME);
  let places: Place[];
  try {
    places = parsePlaces(await readFile(dataPath, 'utf8'));
  } catch (error) {
    if (
      localFile !== undefined ||
      (error as NodeJS.ErrnoException).code !== 'ENOENT'
    )
      throw error;
    places = await downloadPlaces(dataPath);
  }
  return (point: Coordinates): NearbyPlace | undefined =>
    nearestPlace(places, point);
}
