import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { allowRequest } from "../_shared/rate-limit.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Cache en mémoire du worker, éphémère : le géocodage temporaire de Mapbox (mapbox.places) interdit de
// stocker les résultats. Il absorbe seulement les rafales (plusieurs visiteurs sur la même carte) : une
// réponse déjà connue ne consomme ni la limite par IP ni un appel Mapbox. Borné à 1000 villes et 1 heure,
// rien n'est écrit sur disque ni en base ; les erreurs ne sont pas gardées.
type Place = { lat: number; lng: number; name: string };
const CACHE_TTL = 36e5;
const CACHE_MAX = 1000;
const cache = new Map<string, { at: number; place: Place | null }>();
const cacheKey = (city: string) => city.trim().toLowerCase().replace(/\s+/g, " ");
function remember(key: string, place: Place | null) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), place });
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const geocodeSchema = z.object({
  city: z.string().trim().min(2, "City name too short").max(100, "City name too long"),
});

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => null);
    const parsed = geocodeSchema.safeParse(body);
    if (!parsed.success) return json({ error: "Invalid input" }, 400);

    const { city } = parsed.data;
    const key = cacheKey(city);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.place ? json(hit.place) : json({ error: "City not found" }, 404);

    // Limite par adresse IP, seulement pour les villes inconnues (elles seules coûtent un appel Mapbox).
    if (!(await allowRequest(req, "geocode", 300, 3600))) return json({ error: "Too many requests" }, 429);

    const MAPBOX_ACCESS_TOKEN = Deno.env.get("MAPBOX_ACCESS_TOKEN");

    if (!MAPBOX_ACCESS_TOKEN) {
      throw new Error("MAPBOX_ACCESS_TOKEN not configured");
    }

    const response = await fetch(
      `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(city)}.json?access_token=${MAPBOX_ACCESS_TOKEN}&country=fr&types=place&limit=1&proximity=2.3522,48.8566`,
      { signal: AbortSignal.timeout(10000) }
    );

    const data = await response.json();

    if (!response.ok) return json({ error: "Server error" }, 502);
    const feature = data?.features?.[0];
    const lng = Number(feature?.center?.[0]), lat = Number(feature?.center?.[1]);
    if (feature && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      const place = { lat, lng, name: String(feature.place_name ?? city) };
      remember(key, place);
      return json(place);
    }
    remember(key, null);
    return json({ error: "City not found" }, 404);
  } catch (_error) {
    return json({ error: "Server error" }, 500);
  }
});
