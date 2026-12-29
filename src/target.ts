/**
 * Whether this is built as a website that any web server can host ("npm run build:web"). Otherwise the program is
 * there too, which runs mods in Minecraft, keeps tiles in a folder, and knows how busy the computer is.
 */
export const IS_WEBSITE: boolean = import.meta.env.MODE === 'web';
