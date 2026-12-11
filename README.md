# SeedVista

Explore the terrain of any Minecraft seed in 3D and 2D, without starting the game.

SeedVista is a Windows app for Minecraft Java Edition **1.21.1** and **26.2**. It supports datapacks and Fabric mods that change the terrain.

> Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.

## Features

- **3D view:** fly through the world like a spectator, with trees, caves and real block textures
- **2D map:** zoom out to see whole continents
- **All dimensions:** Overworld, Nether and End, plus dimensions added by datapacks
- **Datapacks and Fabric mods:** drop in a `.zip` or `.jar` file
- **Fast:** vanilla terrain is calculated mostly on the graphics card
- **Layers:** cut the world open at any height to look inside
- **Biomes:** point at the ground to see the biome and coordinates
- **FPS display:** shows frame rate and CPU, GPU and memory usage

## Download

Get the installer from the [Releases](https://github.com/kapperpro/seedvista/releases) page and run it. No administrator rights are needed.

Windows may warn about an unknown publisher because the installer is not signed. Choose **More info**, then **Run anyway**.

### Requirements

- 64-bit Windows 10 or 11
- An internet connection to load Minecraft's world generation data and textures
- A graphics card with WebGPU support is recommended
- **Only for mods that generate terrain with their own code, such as Big Globe:** Java 21 for Minecraft 1.21.1, or Java 25 for 26.2. The first time, the app asks you to accept the [Minecraft EULA](https://aka.ms/MinecraftEULA) and downloads a Minecraft server.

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

- Only Minecraft 1.21.1 and 26.2 are supported
- Only Fabric mods can be run, not Forge or NeoForge mods
- Structures such as villages are not shown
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

## Built with

[Electron](https://www.electronjs.org), [React](https://react.dev), [Three.js](https://threejs.org), [deepslate](https://github.com/misode/deepslate) and [Vite](https://vite.dev). World generation data and textures are loaded from [misode/mcmeta](https://github.com/misode/mcmeta).

## License

Licensed under the [Apache License 2.0](LICENSE). If you share this project or a modified version of it, include the license and the attribution from the [NOTICE](NOTICE) file.

Minecraft and its assets belong to Mojang and Microsoft and are not covered by this license.