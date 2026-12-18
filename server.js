import http from "node:http";

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const IA = "https://archive.org";
const USER_AGENT = "LeinardHiFi/1.0 (+https://github.com/leinardevans-create/Leinard-Project)";
const LICENSES = [
  "creativecommons.org/publicdomain/zero",
  "creativecommons.org/licenses/by/",
  "creativecommons.org/licenses/by-sa/",
  "creativecommons.org/licenses/publicdomain/"
];

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "cache-control": "public, max-age=60"
  });
  res.end(body);
}

function isAllowedLicense(value = "") {
  const license = String(value).toLowerCase();
  return LICENSES.some(prefix => license.includes(prefix));
}

function encodeId(identifier, filename) {
  return Buffer.from(JSON.stringify({ identifier, filename })).toString("base64url");
}

function decodeId(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed.identifier !== "string" || typeof parsed.filename !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function getJson(url) {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, "accept": "application/json" },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`);
  return response.json();
}

function durationSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function numeric(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function fileIsFlac(file) {
  return typeof file?.name === "string" && file.name.toLowerCase().endsWith(".flac");
}

function fileScore(file) {
  const name = file.name.toLowerCase();
  const size = numeric(file.size) || 0;
  return (/(24.?bit|96.?khz|192.?khz)/.test(name) ? 100000000000 : 0) + size;
}

async function getFlacItem(identifier) {
  const meta = await getJson(`${IA}/metadata/${encodeURIComponent(identifier)}`);
  const metadata = meta.metadata || {};
  const license = metadata.licenseurl || metadata.license || "";
  if (!isAllowedLicense(license)) return null;

  const files = Array.isArray(meta.files) ? meta.files.filter(fileIsFlac) : [];
  if (!files.length) return null;
  files.sort((a, b) => fileScore(b) - fileScore(a));
  const file = files[0];
  const filename = file.name;
  const url = `${IA}/download/${encodeURIComponent(identifier)}/${filename.split("/").map(encodeURIComponent).join("/")}`;

  const bitDepth = numeric(file.bitdepth ?? metadata.bitdepth ?? metadata.bit_depth);
  const sampleRate = numeric(file.samplerate ?? file.sample_rate ?? metadata.samplerate ?? metadata.sample_rate);
  const hiRes = Boolean((bitDepth && bitDepth > 16) || (sampleRate && sampleRate > 48000));
  const title = String(metadata.title || filename.replace(/\.flac$/i, ""));
  const artist = String(metadata.creator || metadata.artist || "Internet Archive contributor");
  const duration = durationSeconds(file.length ?? metadata.runtime);

  return {
    id: encodeId(identifier, filename),
    title,
    artist,
    album: String(metadata.album || ""),
    duration,
    artworkURL: `${IA}/services/img/${encodeURIComponent(identifier)}`,
    format: "flac",
    audioQuality: hiRes ? "HI_RES_LOSSLESS" : "LOSSLESS",
    streamURL: url,
    _sampleRate: sampleRate,
    _bitDepth: bitDepth
  };
}

async function search(query) {
  const clean = query.trim().slice(0, 180);
  if (!clean) return [];
  const lucene = `(${clean.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ")}) AND mediatype:audio`;
  const params = new URLSearchParams({
    q: lucene,
    fl: "identifier,title,creator,licenseurl",
    rows: "20",
    page: "1",
    output: "json",
    sort: "downloads desc"
  });
  const result = await getJson(`${IA}/advancedsearch.php?${params.toString()}`);
  const docs = result?.response?.docs || [];
  const settled = await Promise.allSettled(docs.map(doc => getFlacItem(doc.identifier)));
  return settled
    .filter(item => item.status === "fulfilled" && item.value)
    .map(item => item.value)
    .slice(0, 12)
    .map(({ _sampleRate, _bitDepth, ...track }) => track);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-allow-headers": "Content-Type"
      });
      return res.end();
    }
    if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });

    if (url.pathname === "/health") {
      return json(res, 200, { ok: true, service: "Leinard HiFi", version: "1.0.0" });
    }
    if (url.pathname === "/manifest.json") {
      return json(res, 200, {
        id: "leinard-hifi",
        name: "Leinard HiFi",
        version: "1.0.0",
        description: "Openly licensed FLAC search; verified hi-res metadata is preferred when available.",
        resources: ["search", "stream"],
        settings: [{
          key: "quality",
          type: "select",
          label: "Audio quality",
          default: "HI_RES_LOSSLESS",
          options: [
            { value: "HI_RES_LOSSLESS", label: "Hi-Res FLAC when verified, otherwise FLAC" },
            { value: "LOSSLESS", label: "Lossless FLAC" }
          ]
        }],
        allowDownloads: true,
        checkValidLossless: false
      });
    }
    if (url.pathname === "/search") {
      const tracks = await search(url.searchParams.get("q") || "");
      return json(res, 200, { tracks });
    }
    if (url.pathname.startsWith("/stream/")) {
      const id = decodeURIComponent(url.pathname.slice("/stream/".length));
      const parsed = decodeId(id);
      if (!parsed) return json(res, 400, { error: "Invalid track id" });
      const item = await getFlacItem(parsed.identifier);
      if (!item || item.id !== id) return json(res, 404, { error: "No openly licensed FLAC stream found" });
      return json(res, 200, {
        url: item.streamURL,
        format: "flac",
        quality: item.audioQuality,
        codec: "flac",
        container: "flac",
        sampleRate: item._sampleRate,
        bitDepth: item._bitDepth,
        encrypted: false
      });
    }
    return json(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    return json(res, 502, { error: "The upstream catalogue is temporarily unavailable" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Leinard HiFi listening on ${HOST}:${PORT}`);
});
