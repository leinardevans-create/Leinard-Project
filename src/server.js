
import http from "node:http";

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const IA = "https://archive.org";
const JAMENDO_API = "https://api.jamendo.com/v3.0";
const AUDIUS_API = "https://api.audius.co/v1";
const OPENVERSE_API = "https://api.openverse.org/v1";
const VERSION = "2.8.0";
const USER_AGENT = "LeinardHiFi/2.8 (+https://github.com/leinardevans-create/Leinard-Project)";
const ALLOWED_LICENSES = [
  "creativecommons.org/publicdomain/zero",
  "creativecommons.org/licenses/by/",
  "creativecommons.org/licenses/by-sa/",
  "creativecommons.org/licenses/publicdomain/",
];
const OPENVERSE_LICENSES = new Set(["cc0", "by", "by-sa"]);
const cache = new Map();
const CACHE_TTL = 120000;

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "cache-control": "public, max-age=60",
  });
  res.end(body);
}
function normalizeText(value) {
  return String(value || "").toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ")
    .trim().replace(/\s+/g, " ");
}
function cleanQuery(value) {
  return String(value || "").trim().slice(0, 180)
    .replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ").replace(/\s+/g, " ").trim();
}
function encodeId(identifier, filename = "") {
  return Buffer.from(JSON.stringify({ identifier, filename })).toString("base64url");
}
function decodeId(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed.identifier !== "string" || typeof parsed.filename !== "string") return null;
    return parsed;
  } catch { return null; }
}
async function getJson(url) {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`);
  return response.json();
}
function numberValue(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
function allowedLicense(value) {
  const license = String(value || "").toLowerCase();
  return ALLOWED_LICENSES.some((item) => license.includes(item));
}
function durationSeconds(value) { return numberValue(value); }

function classifyTrack({ title = "", artist = "", album = "", filename = "", identifier = "", query = "" }) {
  const searchable = normalizeText(`${title} ${album} ${filename} ${identifier}`);
  const queryTokens = normalizeText(query).split(" ").filter(Boolean);
  const artistTokens = normalizeText(artist).split(" ").filter(Boolean);
  const titleTokens = normalizeText(title).split(" ").filter(Boolean);
  const artistMatch = queryTokens.length > 0 && queryTokens.every((token) => artistTokens.includes(token));
  const titleMatch = queryTokens.length > 0 && queryTokens.every((token) => titleTokens.includes(token));
  let recordingType = "track";
  if (/\b(multitrack|multitracks|stems?|vocal[0-9]*|isolated vocals?|acapella stems?)\b/.test(searchable)) recordingType = "stems";
  else if (/\b(live|concert|festival|glastonbury|bbc recording|live from)\b/.test(searchable)) recordingType = "live";
  else if (/\b(type beat|instrumental|karaoke|backing track|no vocals|beat)\b/.test(searchable)) recordingType = "instrumental";
  return { recordingType, matchType: artistMatch ? "artist" : titleMatch ? "title" : "metadata", artistMatch };
}
function getQuality(file, metadata) {
  const bitDepth = numberValue(file.bitdepth ?? metadata.bitdepth ?? metadata.bit_depth);
  const sampleRate = numberValue(file.samplerate ?? file.sample_rate ?? metadata.samplerate ?? metadata.sample_rate);
  return { bitDepth, sampleRate, hiRes: Boolean((bitDepth && bitDepth > 16) || (sampleRate && sampleRate > 48000)) };
}
function archiveDownloadUrl(identifier, filename) {
  const safeName = filename.split("/").map(encodeURIComponent).join("/");
  return `${IA}/download/${encodeURIComponent(identifier)}/${safeName}`;
}

/* INTERNET ARCHIVE: only allow-listed CC/public-domain FLAC files */
async function getArchiveTrack(identifier, query = "") {
  if (!identifier) return null;
  const metadataResponse = await getJson(`${IA}/metadata/${encodeURIComponent(identifier)}`);
  const metadata = metadataResponse.metadata || {};
  if (!allowedLicense(metadata.licenseurl || metadata.license || "")) return null;
  const files = (metadataResponse.files || []).filter((file) =>
    typeof file.name === "string" && file.name.toLowerCase().endsWith(".flac"));
  if (!files.length) return null;
  files.sort((a, b) => {
    const qa = getQuality(a, metadata), qb = getQuality(b, metadata);
    if (qa.hiRes !== qb.hiRes) return qb.hiRes ? 1 : -1;
    return (numberValue(b.size) || 0) - (numberValue(a.size) || 0);
  });
  const file = files[0], quality = getQuality(file, metadata), filename = file.name;
  const title = String(metadata.title || filename.replace(/\.flac$/i, ""));
  const artist = String(metadata.creator || metadata.artist || "Internet Archive contributor");
  const album = String(metadata.album || "");
  return {
    id: encodeId(identifier, filename), title, artist, album,
    duration: durationSeconds(file.length ?? metadata.runtime),
    artworkURL: `${IA}/services/img/${encodeURIComponent(identifier)}`,
    format: "flac", audioQuality: quality.hiRes ? "HI_RES_LOSSLESS" : "LOSSLESS",
    streamURL: archiveDownloadUrl(identifier, filename), source: "Internet Archive",
    ...classifyTrack({ title, artist, album, filename, identifier, query }),
    _sampleRate: quality.sampleRate, _bitDepth: quality.bitDepth,
  };
}
function scoreArchive(doc, query) {
  const q = normalizeText(query), title = normalizeText(doc.title), artist = normalizeText(doc.creator), album = normalizeText(doc.album);
  const tokens = q.split(" ").filter(Boolean);
  if (!tokens.length) return 0;
  const words = `${title} ${artist} ${album}`.split(" ");
  const matches = tokens.filter((token) => words.includes(token)).length;
  if (matches !== tokens.length) return 0;
  let score = matches * 5;
  if (title === q) score += 30;
  if (artist === q) score += 35;
  if (title.includes(q)) score += 20;
  if (artist.includes(q)) score += 25;
  if (album.includes(q)) score += 10;
  return score;
}
async function searchArchive(query) {
  const safe = cleanQuery(query), tokens = safe.split(" ").filter(Boolean);
  if (!tokens.length) return [];
  const expressions = [
    `title:"${safe}" OR creator:"${safe}"`,
    tokens.map((t) => `(title:${t} OR creator:${t})`).join(" AND "),
  ];
  const pages = await Promise.allSettled(expressions.map(async (expression) => {
    const params = new URLSearchParams({
      q: `(${expression}) AND mediatype:audio`,
      fl: "identifier,title,creator,album,licenseurl", rows: "60", output: "json", sort: "downloads desc",
    });
    const result = await getJson(`${IA}/advancedsearch.php?${params}`);
    return result?.response?.docs || [];
  }));
  const docs = pages.filter((item) => item.status === "fulfilled").flatMap((item) => item.value);
  const unique = new Map();
  for (const doc of docs) {
    if (!doc.identifier) continue;
    const score = scoreArchive(doc, safe);
    if (score && (!unique.has(doc.identifier) || score > unique.get(doc.identifier).score))
      unique.set(doc.identifier, { doc, score });
  }
  const ranked = [...unique.values()].sort((a, b) => b.score - a.score).slice(0, 35);
  const tracks = await Promise.all(ranked.map(async ({ doc, score }) => {
    try { const track = await getArchiveTrack(doc.identifier, safe); return track ? { ...track, _score: score } : null; }
    catch { return null; }
  }));
  return tracks.filter(Boolean).sort((a, b) => b._score - a._score)
    .map(({ _score, _sampleRate, _bitDepth, ...track }) => track);
}

/* JAMENDO */
async function searchJamendo(query) {
  const clientId = process.env.JAMENDO_CLIENT_ID;
  if (!clientId || !query) return [];
  const params = new URLSearchParams({
    client_id: clientId, format: "json", limit: "50", search: query,
    type: "single albumtrack", audioformat: "flac", audiodlformat: "flac", include: "licenses",
  });
  const response = await getJson(`${JAMENDO_API}/tracks/?${params}`);
  const items = Array.isArray(response?.results) ? response.results : [];
  const queryTokens = normalizeText(query).split(" ").filter(Boolean);
  const ranked = items.filter((track) => track?.id && track.audio).map((track) => {
    const title = String(track.name || "Untitled"), artist = String(track.artist_name || "Unknown artist");
    const titleWords = normalizeText(title).split(" "), artistWords = normalizeText(artist).split(" ");
    if (!queryTokens.every((token) => [...titleWords, ...artistWords].includes(token))) return null;
    let score = 0;
    if (normalizeText(artist) === normalizeText(query)) score += 100;
    if (normalizeText(title) === normalizeText(query)) score += 90;
    if (queryTokens.every((token) => artistWords.includes(token))) score += 50;
    if (queryTokens.every((token) => titleWords.includes(token))) score += 40;
    return { track, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  return ranked.map(({ track }) => {
    const title = String(track.name || "Untitled"), artist = String(track.artist_name || "Unknown artist"), album = String(track.album_name || "");
    return {
      id: encodeId(`jamendo:${track.id}`, "track.flac"), title, artist, album,
      duration: durationSeconds(track.duration), artworkURL: String(track.album_image || track.image || ""),
      format: "flac", audioQuality: "LOSSLESS", streamURL: String(track.audio), source: "Jamendo",
      ...classifyTrack({ title, artist, album, query }),
    };
  });
}
async function getJamendoStream(trackId) {
  const clientId = process.env.JAMENDO_CLIENT_ID;
  if (!clientId || !/^\d+$/.test(String(trackId))) return null;
  const params = new URLSearchParams({ client_id: clientId, format: "json", id: String(trackId), audioformat: "flac" });
  const response = await getJson(`${JAMENDO_API}/tracks/?${params}`);
  const track = response?.results?.[0];
  if (!track?.audio) return null;
  return { url: String(track.audio), format: "flac", quality: "LOSSLESS", codec: "flac", container: "flac", encrypted: false };
}

/* AUDIUS: user-uploaded catalog; MP3 stream, not lossless */
async function searchAudius(query) {
  if (!query) return [];
  const params = new URLSearchParams({ query, limit: "30", sort_method: "relevant", app_name: "LeinardHiFi" });
  const response = await getJson(`${AUDIUS_API}/tracks/search?${params}`);
  const items = Array.isArray(response?.data) ? response.data : [];
  const q = normalizeText(query), tokens = q.split(" ").filter(Boolean);
  return items.filter((t) => t?.id && t?.title && t?.user?.name).map((t) => {
    const title = String(t.title), artist = String(t.user.name);
    const titleWords = normalizeText(title).split(" "), artistWords = normalizeText(artist).split(" ");
    const artistMatch = tokens.length && tokens.every((x) => artistWords.includes(x));
    const titleMatch = tokens.length && tokens.every((x) => titleWords.includes(x));
    if (!artistMatch && !titleMatch) return null;
    return {
      id: encodeId(`audius:${t.id}`, ""), title, artist, album: "",
      duration: durationSeconds(t.duration), artworkURL: String(t.artwork?.["480x480"] || t.artwork?.["150x150"] || ""),
      format: "mp3", audioQuality: "LOSSY", streamURL: `${AUDIUS_API}/tracks/${encodeURIComponent(t.id)}/stream?app_name=LeinardHiFi`,
      source: "Audius", sourceURL: String(t.permalink || ""), ...classifyTrack({ title, artist, query }),
    };
  }).filter(Boolean);
}

/* OPENVERSE: filter to CC0, CC BY and CC BY-SA audio in music category */
async function searchOpenverse(query) {
  if (!query) return [];
  const params = new URLSearchParams({
    q: query, page_size: "30", category: "music", license: "cc0,by,by-sa",
    filter_dead: "true",
  });
  const response = await getJson(`${OPENVERSE_API}/audio/?${params}`);
  const items = Array.isArray(response?.results) ? response.results : [];
  const tokens = normalizeText(query).split(" ").filter(Boolean);
  return items.filter((item) => item?.id && item?.url && OPENVERSE_LICENSES.has(String(item.license || "").toLowerCase()))
    .map((item) => {
      const title = String(item.title || "Untitled"), artist = String(item.creator || "Unknown creator");
      const titleWords = normalizeText(title).split(" "), artistWords = normalizeText(artist).split(" ");
      const artistMatch = tokens.length && tokens.every((x) => artistWords.includes(x));
      const titleMatch = tokens.length && tokens.every((x) => titleWords.includes(x));
      if (!artistMatch && !titleMatch) return null;
      const ext = String(item.filetype || item.url.split("?")[0].split(".").pop() || "audio").toLowerCase();
      const format = ["flac", "wav", "mp3", "ogg", "m4a"].includes(ext) ? ext : "audio";
      const lossless = format === "flac" || format === "wav";
      return {
        id: encodeId(`openverse:${item.id}`, String(item.url)), title, artist, album: "",
        duration: durationSeconds(item.duration), artworkURL: String(item.thumbnail || ""),
        format, audioQuality: lossless ? "LOSSLESS" : "LOSSY", streamURL: String(item.url),
        source: "Openverse", sourceURL: String(item.foreign_landing_url || item.detail_url || ""),
        license: String(item.license || ""), licenseURL: String(item.license_url || ""),
        ...classifyTrack({ title, artist, query }),
      };
    }).filter(Boolean);
}

/* SEARCH, DEDUPLICATION AND CACHE */
async function search(query) {
  const clean = cleanQuery(query);
  if (!clean) return [];
  const key = normalizeText(clean), cached = cache.get(key);
  if (cached && Date.now() - cached.time < CACHE_TTL) return cached.tracks;
  const jobs = await Promise.allSettled([
    searchJamendo(clean), searchArchive(clean), searchAudius(clean), searchOpenverse(clean),
  ]);
  const names = ["Jamendo", "Internet Archive", "Audius", "Openverse"];
  const results = jobs.map((job, i) => {
    if (job.status === "fulfilled") return job.value;
    console.error(`${names[i]} error:`, job.reason?.message);
    return [];
  });
  const seen = new Set();
  const tracks = results.flat().filter((track) => {
    const identity = normalizeText(`${track.artist} ${track.title}`);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).slice(0, 50);
  cache.set(key, { time: Date.now(), tracks });
  if (cache.size > 150) { const oldest = cache.keys().next().value; if (oldest) cache.delete(oldest); }
  return tracks;
}

/* RECHORD-COMPATIBLE HTTP API */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "Content-Type" });
      return res.end();
    }
    if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
    if (url.pathname === "/health") {
      return json(res, 200, { ok: true, service: "Leinard HiFi", version: VERSION, sources: ["Jamendo", "Internet Archive", "Audius", "Openverse"] });
    }
    if (url.pathname === "/manifest.json") {
      return json(res, 200, {
        id: "leinard-hifi", name: "Leinard HiFi", version: VERSION,
        description: "Music search across Jamendo, openly licensed Internet Archive recordings, Audius and Openverse. Formats and licenses vary by source.",
        resources: ["search", "stream"],
        settings: [{ key: "quality", type: "select", label: "Audio quality", default: "HI_RES_LOSSLESS", options: [
          { value: "HI_RES_LOSSLESS", label: "Hi-Res FLAC when verified, otherwise best available" },
          { value: "LOSSLESS", label: "Lossless when available" },
        ] }],
        allowDownloads: true, checkValidLossless: false,
      });
    }
    if (url.pathname === "/search") {
      const tracks = await search(url.searchParams.get("q") || "");
      return json(res, 200, { tracks });
    }
    if (url.pathname.startsWith("/stream/")) {
      const encoded = url.pathname.slice("/stream/".length);
      const parsed = decodeId(decodeURIComponent(encoded));
      if (!parsed) return json(res, 400, { error: "Invalid track id" });

      if (parsed.identifier.startsWith("jamendo:")) {
        const stream = await getJamendoStream(parsed.identifier.slice("jamendo:".length));
        if (!stream) return json(res, 404, { error: "Jamendo stream unavailable" });
        return json(res, 200, stream);
      }
      if (parsed.identifier.startsWith("audius:")) {
        const id = parsed.identifier.slice("audius:".length);
        return json(res, 200, {
          url: `${AUDIUS_API}/tracks/${encodeURIComponent(id)}/stream?app_name=LeinardHiFi`,
          format: "mp3", quality: "LOSSY", codec: "mp3", container: "mp3", encrypted: false,
        });
      }
      if (parsed.identifier.startsWith("openverse:")) {
        if (!/^https?:\/\//i.test(parsed.filename)) return json(res, 400, { error: "Invalid Openverse audio URL" });
        const ext = parsed.filename.split("?")[0].split(".").pop().toLowerCase();
        const format = ["flac", "wav", "mp3", "ogg", "m4a"].includes(ext) ? ext : "audio";
        const lossless = format === "flac" || format === "wav";
        return json(res, 200, {
          url: parsed.filename, format, quality: lossless ? "LOSSLESS" : "LOSSY",
          codec: format, container: format, encrypted: false,
        });
      }
      const track = await getArchiveTrack(parsed.identifier);
      if (!track || track.id !== encoded) return json(res, 404, { error: "No openly licensed FLAC stream found" });
      return json(res, 200, {
        url: track.streamURL, format: "flac", quality: track.audioQuality, codec: "flac", container: "flac",
        sampleRate: track._sampleRate, bitDepth: track._bitDepth, encrypted: false,
      });
    }
    return json(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    return json(res, 502, { error: "The upstream catalogue is temporarily unavailable" });
  }
});
server.listen(PORT, HOST, () => console.log(`Leinard HiFi ${VERSION} listening on ${HOST}:${PORT}`));
