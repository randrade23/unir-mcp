/**
 * Notices kept by hand, reviewed one by one. To add one: a unique `id`, the page that announced it as `sourceUrl`, a
 * short Portuguese `text` in our own words (never copied) and the `period`, in Lisbon time. It stops showing at `until`;
 * delete the entry some time after. Validated at start-up and by the tests.
 */
import type { Notice } from "./notices.js";

export const NOTICES: readonly Notice[] = [];
