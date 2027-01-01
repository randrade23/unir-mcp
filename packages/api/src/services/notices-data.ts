/**
 * Notices kept by hand, reviewed one by one. To add one: a unique `id`, the page that announced it as `sourceUrl`, a
 * short Portuguese `text` in our own words (never copied) and the `period`, in Lisbon time. It stops showing at `until`;
 * delete the entry some time after. Validated at start-up and by the tests.
 */
import type { Notice } from "./notices.js";

export const NOTICES: readonly Notice[] = [
  {
    // See also ended-lines.ts.
    id: "linhas-trofa-2027",
    sourceUrl: "https://echoboomer.pt/vao-viajar-entre-a-trofa-e-o-porto-a-rede-de-transportes-muda-ja-a-1-de-janeiro",
    publishedAt: "2026-12-31",
    text: "Desde 1 de janeiro, a linha 6309 substitui as linhas 6313 e 6316 entre Famalicão, Trofa, Maia e o Porto, e a 6305 foi reforçada. Os horários novos destas linhas ainda não estão disponíveis aqui.",
    period: { from: "2027-01-01T00:00", until: "2027-01-11T00:00" },
  },
];
