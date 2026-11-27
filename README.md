# 541 P — Concept Sports Car

An interactive, physically simulated 3D concept car. The 541 P is an original fictional design study: a mid-engine,
naturally aspirated 6.5-litre 65° V12 sports prototype with a front e-axle, presented in three venues.

- **Showroom** — turntable presentation, hotspots, doors, lighting moods, specification sheet.
- **Wind tunnel** — live flow visualisation, smoke rake, pressure-sensitive paint and an active wing.
- **Track** — driveable circuit with tyre, gearbox, aero and hybrid models, plus lap timing and telemetry.

The interface ships in **English (default) and Simplified Chinese**; use the language button in the top-right corner.

## Tech stack

- [three.js](https://threejs.org/) 0.186 (bundled, no runtime CDN dependency)
- Vite 7 with `vite-plugin-singlefile`
- No framework, no runtime dependencies beyond three.js
- Procedural geometry, textures, audio and vehicle physics (WebGL2 + WebAudio)

## Requirements

- Node.js 20.19+ or 22.12+
- A desktop browser with WebGL2

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

The build writes a single self-contained `docs/index.html` (JavaScript, CSS and three.js inlined).

## Deploy

The committed `docs/` folder is the published artifact. Point GitHub Pages at the `docs/` directory of the
`main` branch.

## Project layout

```
index.html          dev entry (loads src/main.js)
src/
  main.js           integration layer: boot, modes, input, frame loop, director
  spec.js           the car's data (dimensions, engine, aero, modes)
  physics.js        vehicle dynamics (480 Hz substeps)
  audio.js          procedural V12 audio
  render.js         renderer, post-processing, adaptive quality
  car/              body, wheels and engine-bay geometry
  venues/           showroom, wind tunnel and track scenes
  reveal.js         silk-reveal cloth simulation
  ui/               HUD, panels, overlays, stylesheet
  i18n/             English/Chinese strings and language switching
docs/               build output (single HTML)
```

## Notes

This is a fictional design study. It is not affiliated with, endorsed by, or derived from any vehicle manufacturer.
