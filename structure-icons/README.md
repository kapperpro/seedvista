# Your own structure icons

Put pictures here to replace the icons that SeedVista shows for structures. Without them, it makes icons of Minecraft's own textures, which it reads from Mojang's servers while it runs; they are not part of this project. Your pictures are used in the Windows app, on the web version and in the list next to the map.

1. Save the picture as `.png` or `.webp`. Square works best, for example 64 × 64 pixels. The background can be transparent.
2. Name it after the structure, for example `village.png`.
3. Build again with `npm run app`, `npm run installer` or `npm run build:web`.

Structures without a picture keep the icon they have now.

## File names

| Dimension | Names |
|---|---|
| Overworld | `abandoned_camp`, `ancient_city`, `buried_treasure`, `desert_pyramid`, `igloo`, `jungle_pyramid`, `mansion`, `mineshaft`, `monument`, `ocean_ruin`, `pillager_outpost`, `ruined_portal`, `shipwreck`, `stronghold`, `swamp_hut`, `trail_ruins`, `trial_chambers`, `village` |
| Nether | `bastion_remnant`, `fortress`, `nether_fossil`, `ruined_portal` |
| End | `end_city` |

- **All variants or one:** `village.png` is for every village, `village_desert.png` only for those in the desert. The more exact name wins.
- **Datapacks and mods:** use the structure's name without what comes before the colon. Point at a structure in the list to see its name.

Do not add pictures from Minecraft or from other people without their permission: everything in this folder is published with the project.
