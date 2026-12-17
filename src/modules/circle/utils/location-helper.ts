/**
 * @file location-helper.ts
 * @description Geocoding, coordinate/map-URL parsing, campus landmark suggestions, and IP-based coarse location helpers for Circle location sharing.
 * @architecture Pure utility module called by `CircleService`; uses native `fetch` with short `AbortController` timeouts against OpenStreetMap Nominatim, Komoot Photon, Open-Meteo, and IP geolocation providers.
 */

/**
 * Standardized location suggestion returned by search and IP-detection endpoints.
 */
export interface LocationSuggestionItem {
  label: string;
  address: string;
  lat: number;
  lng: number;
  category?: string;
  source: 'coordinates' | 'nominatim' | 'photon' | 'open_meteo' | 'landmark' | 'ip_geolocation';
  mapUrl: string;
}

/**
 * Normalized metadata object persisted inside a `LOCATION` chat message's `metadata` JSON column.
 */
export interface NormalizedLocationMetadata {
  kind: 'LOCATION';
  label: string;
  address: string;
  lat: number;
  lng: number;
  isLive: boolean;
  accuracyMeters?: number;
  mapUrl: string;
  source: string;
}

/**
 * Built-in Northstar Campus landmarks returned immediately for empty queries
 * and offline/local search matches without waiting on external geocoders.
 */
const DEFAULT_LANDMARKS: Array<{
  label: string;
  address: string;
  lat: number;
  lng: number;
  category: string;
}> = [
  {
    label: 'IIIT Naya Raipur — Academic Block A',
    address: 'Plot No. I-7, Sector 24, Atal Nagar, Naya Raipur, Chhattisgarh',
    lat: 21.1285,
    lng: 81.7662,
    category: 'Campus',
  },
  {
    label: 'Central Library & Study Hall',
    address: 'Knowledge Resource Center, Northstar Campus',
    lat: 21.1292,
    lng: 81.7654,
    category: 'Campus',
  },
  {
    label: 'SAC Student Activity Center',
    address: 'Clubs, Cultural & Indoor Hall, Campus',
    lat: 21.1278,
    lng: 81.7671,
    category: 'Campus',
  },
  {
    label: 'Hostel Courtyard',
    address: 'Residential Campus Block',
    lat: 21.1269,
    lng: 81.768,
    category: 'Campus',
  },
];

/**
 * Builds a shareable Google Maps pin URL rounded to 6 decimal places (~0.11 m precision).
 */
export function buildGoogleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${Number(lat.toFixed(6))},${Number(lng.toFixed(6))}`;
}

/**
 * Checks that `lat` is within [-90, 90] and `lng` is within [-180, 180] and both are finite numbers.
 */
export function isValidCoordinatePair(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Parses raw "lat, lng" strings as well as Google Maps, Apple Maps, and OpenStreetMap links.
 */
export function parseCoordinatesOrMapUrl(
  rawInput?: string | null,
): { lat: number; lng: number } | null {
  const raw = (rawInput || '').trim();
  if (!raw) return null;

  // Step 1: Check for a plain "lat, lng" (or semicolon/space-separated) coordinate string.
  const coordPairRegex =
    /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
  const direct = raw.match(coordPairRegex);
  if (direct) {
    const lat = Number(direct[1]);
    const lng = Number(direct[2]);
    if (isValidCoordinatePair(lat, lng)) {
      return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    }
  }

  // Matches !3d<lat>!4d<lng> in full Google Maps place URLs
  const bangMatch = raw.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if (bangMatch) {
    const lat = Number(bangMatch[1]);
    const lng = Number(bangMatch[2]);
    if (isValidCoordinatePair(lat, lng)) {
      return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    }
  }

  // Matches @lat,lng in Google Maps URLs
  const atMatch = raw.match(/@(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lng = Number(atMatch[2]);
    if (isValidCoordinatePair(lat, lng)) {
      return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    }
  }

  // Matches ?q=lat,lng, ?ll=lat,lng, ?center=lat,lng, or #map=zoom/lat/lng
  try {
    // Step 2: Check standard URL query parameters (?q=, ?ll=, ?center=, ?mlat=&mlon=) and OSM #map= hashes.
    const parsed = new URL(raw);
    for (const key of ['q', 'query', 'll', 'sll', 'center']) {
      const val = parsed.searchParams.get(key);
      if (val) {
        const inner = val.match(
          /(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/,
        );
        if (inner) {
          const lat = Number(inner[1]);
          const lng = Number(inner[2]);
          if (isValidCoordinatePair(lat, lng)) {
            return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
          }
        }
      }
    }
    const mlat = parsed.searchParams.get('mlat');
    const mlon = parsed.searchParams.get('mlon');
    if (mlat && mlon) {
      const lat = Number(mlat);
      const lng = Number(mlon);
      if (isValidCoordinatePair(lat, lng)) {
        return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
      }
    }
    const hashMap = parsed.hash.match(
      /#map=\d+\/(-?\d{1,2}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)/,
    );
    if (hashMap) {
      const lat = Number(hashMap[1]);
      const lng = Number(hashMap[2]);
      if (isValidCoordinatePair(lat, lng)) {
        return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
      }
    }
  } catch {
    // Non-URL string; ignore
  }

  return null;
}

/**
 * Sanitizes and normalizes user-submitted location fields into a consistent `NormalizedLocationMetadata` payload.
 */
export function normalizeLocationMetadata(input: {
  label?: string;
  address?: string;
  lat: number;
  lng: number;
  isLive?: boolean;
  accuracyMeters?: number;
  source?: string;
}): NormalizedLocationMetadata {
  const lat = Number(Number(input.lat).toFixed(6));
  const lng = Number(Number(input.lng).toFixed(6));
  // Clamp label/address lengths and round accuracyMeters to a non-negative integer if supplied.
  const cleanLabel =
    (input.label || '').trim().slice(0, 140) ||
    (input.isLive ? 'My Live Location' : 'Pinned Location');
  const cleanAddress = (input.address || '').trim().slice(0, 300);
  const acc =
    typeof input.accuracyMeters === 'number' &&
    Number.isFinite(input.accuracyMeters) &&
    input.accuracyMeters >= 0
      ? Math.round(input.accuracyMeters)
      : undefined;

  return {
    kind: 'LOCATION',
    label: cleanLabel,
    address: cleanAddress,
    lat,
    lng,
    isLive: Boolean(input.isLive),
    ...(acc !== undefined ? { accuracyMeters: acc } : {}),
    mapUrl: buildGoogleMapsUrl(lat, lng),
    source: (input.source || (input.isLive ? 'device_gps' : 'selected_pin')).slice(
      0,
      40,
    ),
  };
}

/**
 * Searches campus landmarks, pasted coordinates/map links, and free public geocoders
 * (Nominatim -> Photon -> Open-Meteo) with graceful offline fallback and coordinate deduplication.
 */
export async function searchLocationsCatalog(
  rawQuery?: string,
  limit = 8,
): Promise<LocationSuggestionItem[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 15);
  const query = (rawQuery || '').trim();

  // Step 1: Return default campus landmarks when the search box is empty.
  if (!query) {
    return DEFAULT_LANDMARKS.slice(0, safeLimit).map((item) => ({
      ...item,
      source: 'landmark' as const,
      mapUrl: buildGoogleMapsUrl(item.lat, item.lng),
    }));
  }

  // Step 2: If the query is a coordinate pair or map link, reverse-geocode it first.
  const parsedCoords = parseCoordinatesOrMapUrl(query);
  const out: LocationSuggestionItem[] = [];
  if (parsedCoords) {
    const rev = await reverseGeocodeLocation(parsedCoords.lat, parsedCoords.lng);
    out.push({
      label: rev.label,
      address: rev.address,
      lat: parsedCoords.lat,
      lng: parsedCoords.lng,
      category: 'Coordinates',
      source: 'coordinates',
      mapUrl: buildGoogleMapsUrl(parsedCoords.lat, parsedCoords.lng),
    });
  }

  // Step 3: Always include matching campus landmarks before hitting external APIs.
  const qLower = query.toLowerCase();
  const landmarkMatches = DEFAULT_LANDMARKS.filter(
    (item) =>
      item.label.toLowerCase().includes(qLower) ||
      item.address.toLowerCase().includes(qLower),
  ).map((item) => ({
    ...item,
    source: 'landmark' as const,
    mapUrl: buildGoogleMapsUrl(item.lat, item.lng),
  }));
  out.push(...landmarkMatches);

  // Step 4: Query external geocoding providers in sequence if more results are needed.
  if (out.length < safeLimit && query.length >= 2 && !parsedCoords) {
    // Provider 1: OpenStreetMap Nominatim (4s timeout so slow geocoding falls back quickly)
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=${safeLimit}&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'NorthstarCampusWorkspace/2.0 (location-share)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      if (res.ok) {
        const rows = (await res.json()) as Array<{
          display_name?: string;
          name?: string;
          lat?: string;
          lon?: string;
          type?: string;
          category?: string;
        }>;
        for (const row of rows || []) {
          const lat = Number(row.lat);
          const lng = Number(row.lon);
          if (!isValidCoordinatePair(lat, lng)) continue;
          const display = (row.display_name || '').trim();
          const label =
            (row.name || '').trim() ||
            display.split(',')[0]?.trim() ||
            `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
          out.push({
            label: label.slice(0, 140),
            address: display.slice(0, 260),
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6)),
            category: row.type || row.category || 'Place',
            source: 'nominatim',
            mapUrl: buildGoogleMapsUrl(lat, lng),
          });
        }
      }
    } catch {
      // Fall through to Photon / Open-Meteo
    }

    // Provider 2: Komoot Photon geocoder (reliable if Nominatim throttles shared cloud IPs)
    if (out.length === 0) {
      // Why: 4s timeout prevents Photon stalls from blocking the Open-Meteo fallback.
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(
          `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=${safeLimit}`,
          {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          },
        ).finally(() => clearTimeout(timeout));
        if (res.ok) {
          const body = (await res.json()) as {
            features?: Array<{
              geometry?: { coordinates?: [number, number] };
              properties?: {
                name?: string;
                street?: string;
                city?: string;
                state?: string;
                country?: string;
                osm_value?: string;
              };
            }>;
          };
          for (const feat of body.features || []) {
            const coords = feat.geometry?.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) continue;
            const lng = Number(coords[0]);
            const lat = Number(coords[1]);
            if (!isValidCoordinatePair(lat, lng)) continue;
            const props = feat.properties || {};
            const addrParts = [
              props.street,
              props.city,
              props.state,
              props.country,
            ].filter((v): v is string => Boolean(v && v.trim()));
            const label =
              (props.name || '').trim() ||
              addrParts[0] ||
              `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
            out.push({
              label: label.slice(0, 140),
              address: addrParts.join(', ').slice(0, 260) || query,
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6)),
              category: props.osm_value || 'Place',
              source: 'photon',
              mapUrl: buildGoogleMapsUrl(lat, lng),
            });
          }
        }
      } catch {
        // Fall through to Open-Meteo
      }
    }

    // Provider 3: Open-Meteo Geocoding API (zero-key reliable global city/town lookup)
    if (out.length === 0) {
      // Why: 4s timeout keeps offline or throttled queries responsive.
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=${safeLimit}&language=en&format=json`,
          {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          },
        ).finally(() => clearTimeout(timeout));
        if (res.ok) {
          const body = (await res.json()) as {
            results?: Array<{
              name?: string;
              latitude?: number;
              longitude?: number;
              admin1?: string;
              country?: string;
              feature_code?: string;
            }>;
          };
          for (const row of body.results || []) {
            const lat = Number(row.latitude);
            const lng = Number(row.longitude);
            if (!isValidCoordinatePair(lat, lng)) continue;
            const label = (row.name || '').trim() || query;
            const address = [row.admin1, row.country]
              .filter((v): v is string => Boolean(v && v.trim()))
              .join(', ');
            out.push({
              label: label.slice(0, 140),
              address: address.slice(0, 260) || label,
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6)),
              category: row.feature_code || 'City',
              source: 'open_meteo',
              mapUrl: buildGoogleMapsUrl(lat, lng),
            });
          }
        }
      } catch {
        // Offline / upstream timeout: return coordinate & landmark matches gracefully
      }
    }
  }

  // Step 5: Deduplicate near-identical coordinates/labels across providers and cap at `safeLimit`.
  const seen = new Set<string>();
  const deduped: LocationSuggestionItem[] = [];
  for (const item of out) {
    const key = `${item.lat.toFixed(4)}:${item.lng.toFixed(4)}:${item.label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
    if (deduped.length >= safeLimit) break;
  }
  return deduped;
}

/**
 * Resolves a latitude/longitude pair into a human-readable label and street address via Nominatim,
 * falling back to formatted coordinate text if the request times out or fails.
 */
export async function reverseGeocodeLocation(
  lat: number,
  lng: number,
): Promise<{ label: string; address: string; lat: number; lng: number; mapUrl: string }> {
  const safeLat = Number(Number(lat).toFixed(6));
  const safeLng = Number(Number(lng).toFixed(6));
  const mapUrl = buildGoogleMapsUrl(safeLat, safeLng);

  // Why: Abort after 3.5s so slow upstream reverse-geocoding never stalls location sharing.
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(safeLat)}&lon=${encodeURIComponent(safeLng)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'NorthstarCampusWorkspace/2.0 (location-reverse)',
        Accept: 'application/json',
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout));

    if (res.ok) {
      const data = (await res.json()) as {
        name?: string;
        display_name?: string;
        address?: {
          road?: string;
          neighbourhood?: string;
          suburb?: string;
          city?: string;
          town?: string;
          state?: string;
          country?: string;
        };
      };
      const parts = [
        data.name,
        data.address?.road,
        data.address?.neighbourhood || data.address?.suburb,
        data.address?.city || data.address?.town,
      ].filter((v): v is string => Boolean(v && v.trim()));
      const label =
        parts[0] ||
        data.display_name?.split(',')[0]?.trim() ||
        `Pinned Location (${safeLat.toFixed(4)}, ${safeLng.toFixed(4)})`;
      const address =
        data.display_name?.trim() ||
        `${safeLat.toFixed(5)}, ${safeLng.toFixed(5)}`;
      return {
        label: label.slice(0, 140),
        address: address.slice(0, 260),
        lat: safeLat,
        lng: safeLng,
        mapUrl,
      };
    }
  } catch {
    // Fallback below if offline or Nominatim unreachable
  }

  return {
    label: `Location (${safeLat.toFixed(4)}, ${safeLng.toFixed(4)})`,
    address: `Coordinates ${safeLat.toFixed(5)}, ${safeLng.toFixed(5)}`,
    lat: safeLat,
    lng: safeLng,
    mapUrl,
  };
}

/**
 * Estimates coarse city-level coordinates from a client IP address (used when browser GPS is unavailable).
 * Falls back across `ipwho.is` and `ipapi.co`, returning `null` if all providers fail.
 */
export async function detectLocationByIp(
  rawIp?: string | null,
): Promise<LocationSuggestionItem | null> {
  // Step 1: Extract the leftmost client IP from X-Forwarded-For and strip IPv6-mapped IPv4 prefixes.
  const cleanedIp = (rawIp || '').split(',')[0]?.trim().replace(/^::ffff:/, '');
  // Why: Private/loopback IPs cannot be geolocated; omit the IP path segment so the provider uses the server's public IP in dev.
  const isPrivateIp =
    !cleanedIp ||
    cleanedIp === '127.0.0.1' ||
    cleanedIp === '::1' ||
    cleanedIp.startsWith('10.') ||
    cleanedIp.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(cleanedIp);

  const ipSegment = !isPrivateIp ? encodeURIComponent(cleanedIp) : '';

  const providers = [
    ipSegment ? `https://ipwho.is/${ipSegment}` : 'https://ipwho.is/',
    ipSegment ? `https://ipapi.co/${ipSegment}/json/` : 'https://ipapi.co/json/',
  ];

  // Step 2: Try free IP geolocation providers in order until one returns valid coordinates.
  for (const url of providers) {
    // Why: 3.5s timeout ensures fast fallback from ipwho.is to ipapi.co.
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));
      if (!res.ok) continue;
      const body = (await res.json()) as {
        success?: boolean;
        latitude?: number;
        longitude?: number;
        city?: string;
        region?: string;
        country?: string;
        country_name?: string;
      };
      if (body.success === false) continue;
      const lat = Number(body.latitude);
      const lng = Number(body.longitude);
      if (!isValidCoordinatePair(lat, lng)) continue;
      const city = (body.city || '').trim();
      const region = (body.region || '').trim();
      const country = (body.country || body.country_name || '').trim();
      const address = [city, region, country].filter(Boolean).join(', ');
      return {
        label: city ? `Near ${city}` : 'Approximate Current Location',
        address: address || 'Detected via network location',
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        category: 'Network',
        source: 'ip_geolocation',
        mapUrl: buildGoogleMapsUrl(lat, lng),
      };
    } catch {
      // Try next provider
    }
  }

  return null;
}
