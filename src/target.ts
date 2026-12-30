/**
 * Whether this is built as a website that any web server can host ("npm run build:web"). Otherwise the program is
 * there too, which runs mods in Minecraft, keeps tiles in a folder, and knows how busy the computer is.
 */
export const IS_WEBSITE: boolean = import.meta.env.MODE === 'web';

/**
 * Whether this runs on a phone. Its graphics chip also draws everything else on the screen, so it freezes while
 * terrain is computed there. Phones only get the map, and calculate it with less. Workers cannot tell, so the page does.
 */
export const IS_PHONE: boolean = IS_WEBSITE && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
