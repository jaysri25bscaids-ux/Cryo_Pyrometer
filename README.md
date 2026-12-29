# Cryogenic Storage Vaults

A two-stage 2D HTML5 Canvas adventure-puzzle game where you pilot an insulated Cryo-Explorer inside a sub-zero storage vault, match color-coded pyrometer filaments via indirect bumper rebounds, regulate overheating kiln zones, protect fragile storage cores, and navigate brittle frost fractures.

## Play Online / Local Setup
Open `index.html` directly in any modern browser, or deploy the repository root directly to **GitHub Pages** (`Settings → Pages → Deploy from a branch → main / root`). No build step or external dependencies required.

## Controls
- **Move Left / Right**: `A` / `D` or `←` / `→`
- **Jump**: `W` / `↑` / `Space` (hold for higher jump; coyote time & jump buffering enabled)
- **Drop Through Platform**: `S` / `↓`
- **Select Filament Color**: Click an emitter diode on the left **`PYRO`** rack, or press `1`–`4` (`1`–`6` in Stage 2)
- **Launch / Aim Filament**: Aim with the mouse (3-bounce angled-bumper trajectory preview) and Left-Click
- **LN₂ Cryo-Beam**: Hold Left-Click (when no filament is selected) to cool pods, kilns, and fragile cores
- **Cryo-Pulse Burst**: `Shift` / `E` / Right-Click
- **Pause / Audio**: `P` / `Esc` to pause · `M` to toggle SFX

## Stages
1. **Stage 1 — Cryogenic Vault**: Introduces platforming, brittle frost fractures, 4-channel color matching, angled bumper reflections, 3 kiln zones, and 3 fragile storage cores (`-60°C` limit).
2. **Stage 2 — Thermal Labyrinth**: Features a 7-bumper multi-bounce deflector labyrinth, 6-channel cross-arranged pyrometer circuits, 7 brittle frost fractures with upper/lower safe routes, 5 faster patrolling ice cubes, 5 hotter kiln zones, and 5 fragile storage cores (`-75°C` limit).

## Features
- Pure **HTML5 Canvas**, **CSS3**, and **Vanilla JavaScript** (`index.html`, `style.css`, `game.js`)
- Procedural **Web Audio** sound effects (footsteps, filament launch, rising bumper ricochets, kiln activation, cryo-beam hiss, stage completion fanfare)
- Live **HUD & Objectives Tracker** (`Match Filaments`, `Kiln Zones`, `Safe Core Temp`, `Avoid Fractures`)
- Persistent **Settings** (`SFX`, `Volume`, `Screen Shake`, `Difficulty`) & **Best Score** via `localStorage`
