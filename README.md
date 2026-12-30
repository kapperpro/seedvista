# SeedVista

**See the terrain of any Minecraft seed in 3D and 2D, without starting the game.**

![SeedVista showing a village by a lake in 3D, with settings on the left and icons for structures](docs/seedvista.webp)

SeedVista works with Minecraft Java Edition **1.21.1**, **26.2**, **26.3** and **26.4.1**. It is a Windows app, and the same code also builds a [web version](#web-version) that runs in the browser. Some functions [only exist in the Windows app](#only-in-the-windows-app).

This is version **0.1.0-alpha.1**. Expect rough edges.

> SeedVista gives you an idea of a world, not an exact copy. Terrain and biomes follow the game closely. Structures and features such as trees are a simplified concept of what you will find there, which keeps SeedVista fast and makes new Minecraft versions easier to support.

> Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.

## Features

- **3D view:** fly through the world like a spectator, with trees, caves and real block textures
- **2D map:** zoom out until you see whole continents; the app starts with it
- **Structures:** simplified villages, strongholds, mansions and more stand where Minecraft puts them, in 3D and on the map, each with an icon above it, a filter and [your own pictures](#your-own-structure-icons) if you like
- **All dimensions:** Overworld, Nether, End and those added by datapacks
- **Datapacks and mods:** drop in a `.zip` or `.jar` file and the world changes with it
- **Modrinth:** search [Modrinth](https://modrinth.com) for datapacks and mods inside the app, and add them with what they need in one click
- **Layers:** cut the world open at any height to look inside
- **Biomes:** point at the ground to see the biome and coordinates
- **Warnings:** SeedVista tells you where the terrain differs from the game

### Only in the Windows app

A website cannot read your Minecraft folder or start programs, so these need the app:

- **Saved worlds:** open a world of your own and see what is really there, with everything that was built. [More about this](#saved-worlds)
- **Mods with their own terrain code**, which run in a hidden Minecraft server. [More about this](#mods-with-their-own-terrain-code)

## Install

Download one of these files from the [Releases](https://github.com/kapperpro/seedvista/releases) page. Neither needs administrator rights.

| File | What it does |
|---|---|
| `SeedVista-Setup-0.1.0-alpha.1.exe` | Installs SeedVista |
| `SeedVista-Portable-0.1.0-alpha.1.exe` | Starts SeedVista without installing it. After you close it, the program and everything it saved are deleted, including settings and downloaded servers. |

If Windows warns about an unknown publisher, choose **More info**, then **Run anyway**. The files are not signed.

The portable version unpacks itself to the temporary folder of Windows each time, so it takes a little longer to start. If the computer is switched off while it runs, its next start deletes the program and the data that were left behind.

### What you need

- Windows 10 or 11, 64-bit
- An internet connection, to load world generation data and textures from Mojang
- Recommended: a graphics card with WebGPU support

### Saved worlds

Choose **Open a saved world**. SeedVista lists the worlds of the Minecraft Launcher, the Modrinth App, Prism Launcher and CurseForge, and you can choose any other folder that has a `level.dat` file.

- Worlds from Minecraft 1.18 on can be opened, with all their dimensions.
- SeedVista only reads them. Nothing in your world is changed.
- Only the parts that someone has visited exist. What Minecraft has not saved yet is missing, so open the world again to see what is new.
- Small things such as flowers, torches and rails are left out, and stairs, slabs and fences are shown as whole blocks.

### Mods with their own terrain code

Mods such as Big Globe calculate terrain with their own program code. SeedVista runs them in a hidden Minecraft server on your computer. This works with Fabric mods, and needs:

| Minecraft | Java |
|---|---|
| 1.21.1 | 21 |
| 26.2 | 25 |

The first time, the app asks you to accept the [Minecraft EULA](https://aka.ms/MinecraftEULA) and downloads the server.

## Controls

| Input | 3D view | 2D map |
|---|---|---|
| Left mouse button + drag | Look around | Move |
| Right mouse button + drag | Move | |
| Mouse wheel | Fly to the pointer | Zoom |
| `W` `A` `S` `D` | Move | Move |
| `Space` / `Shift` | Up / down | |
| `Ctrl` while flying, or `W` twice | Sprint, until you stop | |
| `F3` | Show or hide the FPS display | Show or hide the FPS display |
| `F11` | Full screen | Full screen |

While you fly in the web version, shortcuts such as `Ctrl`+`S` or `Ctrl`+`D` do nothing. Browsers do not let a page block `Ctrl`+`W`, so in 3D it asks before it closes. To sprint, press `W` twice instead, or use full screen (`F11`), where Chrome and Edge block that one as well.

The flying speed can be set with a slider under “Display”. By default it is automatic: faster from high above, and the longer you fly.

On phones, the web version only has the 2D map.

## What differs from the game

Structures and features are a concept of the game, not a 1:1 copy:

- Very few structures can be wrong or missing, and some villages differ in a few houses. Foundations and the depth of wrecks and ruins are estimated.
- Where SeedVista does not know what a structure looks like, as with some mods, a small house stands in for it.
- Temples, swamp huts, monuments, fortresses, strongholds, mineshafts and buried treasure have the right place and size but simplified blocks. Mansions are simplified in size as well.
- The ground is not dug out around structures, so you see those below it when you cut the world: in 3D at any height that reaches them, on the map within 5 blocks of the structure. Their icons always show.
- Trees and details of basalt deltas are in other places.

The terrain differs as well:

- Water and lava below ground (aquifers) are missing, which also changes some shores and sea floors.
- Ore veins are not shown.
- Far terrain is rougher than near terrain.
- Forge and NeoForge mods with their own terrain code do not run.

## Build from source

You need [Node.js](https://nodejs.org) 22.12 or newer.

```sh
npm install
npx install-electron
npm run app
```

For the installer and the portable version, also install [Inno Setup 6](https://jrsoftware.org/isdl.php). The results are in `installer/output`.

```sh
npm run installer
```

### Your own structure icons

Put a `.png` or `.webp` file into the folder [`structure-icons`](structure-icons), name it after the structure, for example `village.png`, and build again. The [list of names](structure-icons/README.md) is in that folder.

### Web version

```sh
npm run build:web
```

This makes a website in `dist-web` that any web server can host. On the branch [`web-version`](https://github.com/kapperpro/seedvista/tree/web-version), `npm run build:site` also builds the pages around it.

- Everything is calculated in the browser. Datapacks and mods you add are not uploaded. Modrinth is only contacted when you open its search.
- Saved worlds cannot be opened, and mods with their own terrain code do not run.
- Without WebGPU, the processor calculates the terrain, which is slower.

### Tests

- `tools/compare` compares heights, biomes and structures with worlds of a real Minecraft server.
- `node tools/check-warnings.mjs` checks the warnings.

## To do

- [ ] Test texture packs in real worlds: open a saved world and see it with your texture pack
- [ ] A version for Linux

## Built with

[Electron](https://www.electronjs.org), [React](https://react.dev), [Three.js](https://threejs.org), [deepslate](https://github.com/misode/deepslate) and [Vite](https://vite.dev).

This project contains no world generation data, biome layouts or textures from Minecraft. SeedVista loads them directly from Mojang's servers.

## License

Licensed under the [Apache License 2.0](LICENSE). If you share this project or a modified version of it, include the license and the attribution from the [NOTICE](NOTICE) file.

Minecraft and its assets belong to Mojang and Microsoft and are not covered by this license.
