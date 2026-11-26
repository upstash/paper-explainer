/**
 * Delete render boxes left behind by crashed runs. Boxes of running jobs are kept unless --force is passed.
 *   npx tsx --env-file=.env scripts/cleanup-boxes.ts [--force]
 */
import { cleanupBoxes } from "../lib/cleanup";

console.log(await cleanupBoxes({ force: process.argv.includes("--force") }));
