/** Where servers, uploads and tiles are kept. Installed, the program itself must not be changed. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATA = process.env.SEED_VIEWER_DATA ?? path.dirname(fileURLToPath(import.meta.url));
