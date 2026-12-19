
import http from "node:http";

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const IA = "https://archive.org";
const VERSION = "2.4.0";

const USER_AGENT =
  "LeinardHiFi/2.4 (+https://github.com/leinardevans-create/Leinard-Project)";

const LICENSES = [
  "creativecommons.org/publicdomain/zero",
  "creativecommons.org/licenses/by/",
  "creativecommons.org/licenses/by-sa/",
  "creativecommons.org/licenses/publicdomain/",
];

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

function isAllowedLicense(value = "") {
  const license = String(value).toLowerCase();
  return LICENSES.some((prefix) => license.includes(prefix));
}

function encodeId(identifier, filename) {
  return Buffer.from(JSON.stringify({ identifier, filename }))
    .toString("base64url");
}

function decodeId(value) {
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8")
    );
    if (
      typeof parsed.identifier !== "string" ||
      typeof parsed.filename !== "string"
    ) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function getJson(url) {
  const response = await fetch(url, {
    headers: {
      "user-agent": USER_AGENT,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    throw new Error(`Internet Archive HTTP ${response.status}`);
  }
  return response.json();
}

function numeric(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const n = Number(value.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function durationSeconds(value) {
  const n = numeric(value);
  return n && n > 0 ? n : undefined;
}

function fileIsFlac(file) {
  return typeof file?.name === "string" &&
    file.name.toLowerCase().endsWith(".flac");
}

function fileQuality(file, metadata) {
  const bitDepth = numeric(
    file.bitdepth ?? metadata.bitdepth ?? metadata.bit_depth
  );
  const sampleRate = numeric(
    file.samplerate ??
    file.sample_rate ??
    metadata.samplerate ??
    metadata.sample_rate
  );

  return {
    bitDepth,
    sampleRate,
    hiRes: Boolean(
      (bitDepth && bitDepth > 16) ||
      (sampleRate && sampleRate > 48000)
    ),
  };
}

function fileScore(file, metadata) {
  const quality = fileQuality(file, metadata);
  const name = file.name.toLowerCase();
  const size = numeric(file.size) || 0;

  let score = size;
  if (quality.hiRes) score += 1000000000000;
  if (quality.bitDepth >= 24) score += 500000000000;
  if (quality.sampleRate >= 96000) score += 250000000000;
  if (/(24.?bit|96.?khz|192.?khz)/.test(name)) {
    score += 100000000000;
  }
  return score;
}

function downloadUrl(identifier, filename) {
  return `${IA}/download/${encodeURIComponent(identifier)}/${filename
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

async function getFlacItem(identifier) {
  if (!identifier) return null;

  const meta = await getJson(
    `${IA}/metadata/${encodeURIComponent(identifier)}`
  );

  const metadata = meta.metadata || {};
  const license = metadata.licenseurl || metadata.license || "";

  if (!isAllowedLicense(license)) return null;

  const files = Array.isArray(meta.files)
    ? meta.files.filter(fileIsFlac)
    : [];

  if (!files.length) return null;

  files.sort(
    (a, b) => fileScore(b, metadata) - fileScore(a, metadata)
  );

  const file = files[0];
  const filename = file.name;
  const quality = fileQuality(file, metadata);

  return {
    id: encodeId(identifier, filename),
    title: String(metadata.title || filename.replace(/\.flac$/i, "")),
    artist: String(
      metadata.creator || metadata.artist || "Internet Archive contributor"
    ),
    album: String(metadata.album || ""),
    duration: durationSeconds(file.length ?? metadata.runtime),
    artworkURL: `${IA}/services/img/${encodeURIComponent(identifier)}`,
    format: "flac",
    audioQuality: quality.hiRes
      ? "HI_RES_LOSSLESS"
      : "LOSSLESS",
    streamURL: downloadUrl(identifier, filename),
    _sampleRate: quality.sampleRate,
    _bitDepth: quality.bitDepth,
  };
}

function cleanQuery(query) {
  return String(query || "")
    .trim()
    .slice(0, 180)
    .replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function scoreArchiveDoc(doc, query) {
  const q = normalizeText(query);
  const title = normalizeText(doc.title);
  const creator = normalizeText(doc.creator);
  const album = normalizeText(doc.album);
  const subject = normalizeText(
    Array.isArray(doc.subject)
      ? doc.subject.join(" ")
      : doc.subject
  );

  if (!q) return 0;

  let score = 0;

  if (creator === q) score += 15;
  else if (creator.includes(q)) score += 12;

  if (title === q) score += 11;
  else if (title.includes(q)) score += 9;

  if (album === q) score += 10;
  else if (album.includes(q)) score += 8;

  const tokens = q.split(" ").filter(Boolean);

  if (tokens.length) {
    const creatorMatches = tokens.filter(
      (token) => creator.includes(token)
    ).length;

    const titleMatches = tokens.filter(
      (token) => title.includes(token)
    ).length;

    const albumMatches = tokens.filter(
      (token) => album.includes(token)
    ).length;

    const subjectMatches = tokens.filter(
      (token) => subject.includes(token)
    ).length;

    score += (creatorMatches / tokens.length) * 5;
    score += (titleMatches / tokens.length) * 3;
    score += (albumMatches / tokens.length) * 2.5;
    score += (subjectMatches / tokens.length) * 1.5;
  }

  return score;
}

async function searchArchive(expression, page = 1) {
  const params = new URLSearchParams({
    q: `(${expression}) AND mediatype:audio`,
    fl: "identifier,title,creator,album,subject,licenseurl",
    rows: "75",
    page: String(page),
    output: "json",
    sort: "downloads desc",
  });

  const result = await getJson(
    `${IA}/advancedsearch.php?${params.toString()}`
  );

  return result?.response?.docs || [];
}

async function mapWithConcurrency(items, limit, callback) {
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;

      try {
        results[index] = await callback(items[index]);
      } catch {
        results[index] = null;
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(limit, items.length) },
      () => worker()
    )
  );

  return results;
}

const searchCache = new Map();
const SEARCH_CACHE_TTL = 2 * 60 * 1000;

function luceneSafe(value) {
  return String(value)
    .replace(/[^a-zA-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function search(query) {
  const clean = cleanQuery(query);
  if (!clean) return [];

  const cacheKey = normalizeText(clean);
  const cached = searchCache.get(cacheKey);

  if (cached && Date.now() - cached.time < SEARCH_CACHE_TTL) {
    return cached.tracks;
  }

  const safe = luceneSafe(clean);
  const tokens = safe.split(" ").filter((token) => token.length > 1);

  if (!tokens.length) return [];

  const phrase =
    `title:"${safe}" OR creator:"${safe}" OR subject:"${safe}"`;

  const allWords = tokens
    .map((token) =>
      `title:${token} OR creator:${token} OR subject:${token}`
    )
    .join(" OR ");

  const titleWords = tokens
    .map((token) => `title:${token}`)
    .join(" AND ");

  const creatorWords = tokens
    .map((token) => `creator:${token}`)
    .join(" AND ");

  const expressions = [
    ...new Set([phrase, allWords, titleWords, creatorWords])
  ];

  // Search two pages per query, with bounded concurrency.
  const searchJobs = expressions.flatMap((expression) =>
    [1, 2].map((page) => ({ expression, page }))
  );

  const pageResults = await mapWithConcurrency(
    searchJobs,
    3,
    ({ expression, page }) => searchArchive(expression, page)
  );

  const docs = pageResults.flatMap((items) =>
    Array.isArray(items) ? items : []
  );

  if (!docs.length) {
    throw new Error("Internet Archive returned no search data");
  }

  const bestDocs = new Map();

  for (const doc of docs) {
    if (!doc.identifier) continue;

    const score = scoreArchiveDoc(doc, clean);
    const previous = bestDocs.get(doc.identifier);

    if (!previous || score > previous.score) {
      bestDocs.set(doc.identifier, { doc, score });
    }
  }

  const rankedDocs = [...bestDocs.values()]
    .filter((item) =>
      item.score >= (tokens.length > 1 ? 1.2 : 1.5)
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 60);

  const results = await mapWithConcurrency(
    rankedDocs,
    4,
    async ({ doc, score }) => {
      const track = await getFlacItem(doc.identifier);
      return track ? { ...track, _searchScore: score } : null;
    }
  );

  const tracks = results
    .filter(Boolean)
    .sort((a, b) => {
      if (a._searchScore !== b._searchScore) {
        return b._searchScore - a._searchScore;
      }

      if (a.audioQuality !== b.audioQuality) {
        return a.audioQuality === "HI_RES_LOSSLESS" ? -1 : 1;
      }

      return (b.duration || 0) - (a.duration || 0);
    })
    .slice(0, 30)
    .map(({ _sampleRate, _bitDepth, _searchScore, ...track }) => track);

  searchCache.set(cacheKey, {
    time: Date.now(),
    tracks,
  });

  if (searchCache.size > 150) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }

  return tracks;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(
    req.url || "/",
    `http://${req.headers.host || "localhost"}`
  );

  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-allow-headers": "Content-Type",
      });
      return res.end();
    }

    if (req.method !== "GET") {
      return json(res, 405, {
        error: "Method not allowed",
      });
    }

    if (url.pathname === "/health") {
      return json(res, 200, {
        ok: true,
        service: "Leinard HiFi",
        version: VERSION,
      });
    }

    if (url.pathname === "/manifest.json") {
      return json(res, 200, {
        id: "leinard-hifi",
        name: "Leinard HiFi",
        version: VERSION,
        description:
          "Deeper paginated multi-pass search for openly licensed FLAC across artists, titles, albums and subjects, with verified Hi-Res priority.",
        resources: ["search", "stream"],
        settings: [
          {
            key: "quality",
            type: "select",
            label: "Audio quality",
            default: "HI_RES_LOSSLESS",
            options: [
              {
                value: "HI_RES_LOSSLESS",
                label: "Hi-Res FLAC when verified, otherwise FLAC",
              },
              {
                value: "LOSSLESS",
                label: "Lossless FLAC",
              },
            ],
          },
        ],
        allowDownloads: true,
        checkValidLossless: false,
      });
    }

    if (url.pathname === "/search") {
      const tracks = await search(
        url.searchParams.get("q") || ""
      );

      return json(res, 200, { tracks });
    }

    if (url.pathname.startsWith("/stream/")) {
      const id = decodeURIComponent(
        url.pathname.slice("/stream/".length)
      );

      const parsed = decodeId(id);

      if (!parsed) {
        return json(res, 400, {
          error: "Invalid track id",
        });
      }

      const item = await getFlacItem(parsed.identifier);

      if (!item || item.id !== id) {
        return json(res, 404, {
          error: "No openly licensed FLAC stream found",
        });
      }

      return json(res, 200, {
        url: item.streamURL,
        format: "flac",
        quality: item.audioQuality,
        codec: "flac",
        container: "flac",
        sampleRate: item._sampleRate,
        bitDepth: item._bitDepth,
        encrypted: false,
      });
    }

    return json(res, 404, {
      error: "Not found",
    });
  } catch (error) {
    console.error(error);

    return json(res, 502, {
      error: "The upstream catalogue is temporarily unavailable",
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `Leinard HiFi ${VERSION} listening on ${HOST}:${PORT}`
  );
});
