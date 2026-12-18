# Leinard HiFi for ReChord

A small HTTP add-on for ReChord. It searches Internet Archive audio items and only returns direct FLAC files whose item metadata declares a public-domain or Creative Commons license.

## ReChord protocol

- `GET /manifest.json` — add-on identity and settings
- `GET /search?q=...` — returns `{ "tracks": [...] }`
- `GET /stream/{track-id}` — returns a JSON stream descriptor
- `GET /health` — deployment health check

Tracks include a direct `streamURL`, so ReChord can play them without a second lookup. Stream descriptors include FLAC and any sample-rate/bit-depth metadata the archive actually publishes.

## Quality and licensing

- FLAC files only; MP3 derivatives are not returned.
- Public-domain / CC0, CC BY, and CC BY-SA license URLs are allowed.
- Hi-res is labeled only when the archive provides metadata showing more than 16-bit or more than 48 kHz. File names alone do not establish bit depth.
- The service cannot guarantee that every search returns results; Internet Archive metadata and availability vary.
- This is a catalogue of openly licensed recordings, not a way to unlock paid streaming services or obtain commercial copyrighted recordings without permission.

## Deploy on Render

- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
- No API key or database required.

## Local run

Requires Node.js 20 or newer:

```sh
npm start
```

Then open `http://localhost:3000/health`.

## License

Project code: MIT. Music files remain subject to the individual license shown by Internet Archive.
