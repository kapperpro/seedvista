# SeedVista

Explore the terrain of any Minecraft seed in 3D and 2D, without starting the game.

SeedVista is a Windows app for Minecraft Java Edition **1.21.1**, **26.2**, **26.3** and **26.4.1**. It supports datapacks and Fabric mods that change the terrain. The same code also builds a [web version](#web-version) that runs entirely in the browser.

> Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.

## Features

- **3D view:** fly through the world like a spectator, with trees, caves and real block textures
- **2D map:** zoom out to see whole continents
- **All dimensions:** Overworld, Nether and End, plus dimensions added by datapacks
- **Structures:** villages, strongholds, mansions and others as icons at their place, with a filter
- **Datapacks and Fabric mods:** drop in a `.zip` or `.jar` file
- **Warnings:** tells you where the terrain differs from the game, for example because a mod needs its own code
- **Fast:** vanilla terrain is calculated mostly on the graphics card
- **Layers:** cut the world open at any height to look inside
- **Biomes:** point at the ground to see the biome and coordinates
- **FPS display:** shows frame rate and CPU, GPU and memory usage

## Download

Get the installer from the [Releases](https://github.com/kapperpro/seedvista/releases) page and run it. No administrator rights are needed.

Windows may warn about an unknown publisher because the installer is not signed. Choose **More info**, then **Run anyway**.

### Requirements

- 64-bit Windows 10 or 11
- An internet connection to load Minecraft's world generation data and textures from Mojang
- A graphics card with WebGPU support is recommended
- **Only for mods that generate terrain with their own code, such as Big Globe:** Java 21 for Minecraft 1.21.1, or Java 25 for 26.2. Such mods do not run in 26.3 and 26.4.1 yet. The first time, the app asks you to accept the [Minecraft EULA](https://aka.ms/MinecraftEULA) and downloads a Minecraft server.

## Controls

| Input | Action |
|---|---|
| Left mouse button + drag | Look around (3D), move the map (2D) |
| Right mouse button + drag | Move (3D) |
| Mouse wheel | Fly to the pointer (3D), zoom (2D) |
| `W` `A` `S` `D` | Move |
| `Space` / `Shift` | Up / down (3D) |
| `F3` | Show or hide the FPS display |
| `F11` | Full screen |

## Limitations

- Only Minecraft 1.21.1, 26.2, 26.3 and 26.4.1 are supported
- Mods that generate terrain with their own code run only in the Windows app, only for Fabric, and only in 1.21.1 and 26.2
- Structures are icons, not buildings. Very few of them can be wrong or missing
- Water and lava below ground (aquifers) are missing, which also changes some shores and sea floors
- Far terrain is rougher than near terrain
- Single trees and details of basalt deltas are placed differently than in the game

## Build from source

You need [Node.js](https://nodejs.org) 22.12 or newer.

```sh
npm install
npx install-electron
npm run app
```

To build the installer, also install [Inno Setup 6](https://jrsoftware.org/isdl.php):

```sh
npm run installer
```

The installer is saved to `installer/output`.

### Web version

```sh
npm run build:web
```

This saves a website to `dist-web` that any web server can host. `npm run build:site` puts it together with the introduction from `website` in `dist-site`, where the web version is at `/app`. Everything is calculated in the browser: datapacks and mods you add are not uploaded, and finished terrain is kept in the browser's storage. It cannot run mods that need their own code. Without WebGPU, terrain is calculated on the processor, which is slower.

### Compare with Minecraft

`tools/compare` checks heights, biomes and structures against worlds of a real Minecraft server, and `node tools/check-warnings.mjs` checks the warnings.

## Built with

[Electron](https://www.electronjs.org), [React](https://react.dev), [Three.js](https://threejs.org), [deepslate](https://github.com/misode/deepslate) and [Vite](https://vite.dev). World generation data, biome layouts and textures are not part of this project. The app loads them directly from Mojang's servers.

## License

Licensed under the [Apache License 2.0](LICENSE). If you share this project or a modified version of it, include the license and the attribution from the [NOTICE](NOTICE) file.

Minecraft and its assets belong to Mojang and Microsoft and are not covered by this license.