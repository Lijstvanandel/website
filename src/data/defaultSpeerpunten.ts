import { SpeerpuntItem } from "../types/speerpunt.js";

export const SPEERPUNT_PRESET_IMAGES: { label: string; url: string }[] = [
  { label: "Voorrang voor inwoners (Wonen)", url: "/assets/speerpunt-voorrang.webp" },
  { label: "Behoud van natuur (Weerribben-Wieden)", url: "/assets/speerpunt-natuur.webp" },
  { label: "Boer terug in beleid", url: "/assets/speerpunt-boeren.webp" },
  { label: "Geen lastenverhoging", url: "/assets/speerpunt-lasten.webp" },
  { label: "Leefbare kernen", url: "/assets/speerpunt-kernen.webp" },
];

export const DEFAULT_SPEERPUNTEN: SpeerpuntItem[] = [
  {
    id: "sp-1",
    title: "Voorrang voor inwoners",
    description:
      "Lokale binding telt bij woningtoewijzing. Onze eigen jongeren en starters verdienen een eerlijke kans op een betaalbaar thuis.",
    imageUrl: "/assets/speerpunt-voorrang.webp",
    hoofdstukNr: 5,
    standpuntNrs: [1, 2, 3, 6],
    order: 1,
    published: true,
  },
  {
    id: "sp-2",
    title: "Behoud van natuur",
    description:
      "Bescherming van Nationaal Park Weerribben-Wieden en onze kenmerkende landschappen als groen erfgoed.",
    imageUrl: "/assets/speerpunt-natuur.webp",
    hoofdstukNr: 9,
    standpuntNrs: [2, 8, 10, 11],
    order: 2,
    published: true,
  },
  {
    id: "sp-3",
    title: "Boer terug in beleid",
    description:
      "Een gemeente die als betrouwbare bondgenoot náást de agrariërs en lokale ondernemers staat, niet ertegenover.",
    imageUrl: "/assets/speerpunt-boeren.webp",
    hoofdstukNr: 9,
    standpuntNrs: [2, 3, 7, 13],
    order: 3,
    published: true,
  },
  {
    id: "sp-4",
    title: "Geen lastenverhoging",
    description:
      "Zuinig huishoudboekje en een lage OZB. De gemeente moet eerst op eigen apparaat besparen voordat lasten stijgen.",
    imageUrl: "/assets/speerpunt-lasten.webp",
    hoofdstukNr: 7,
    standpuntNrs: [1, 2, 3, 4],
    order: 4,
    published: true,
  },
  {
    id: "sp-5",
    title: "Leefbare kernen",
    description:
      "Behoud van dorpshuizen, scholen, veilige fietspaden en directe inspraak voor alle 43 wijken en kernen.",
    imageUrl: "/assets/speerpunt-kernen.webp",
    hoofdstukNr: 4,
    standpuntNrs: [5, 7, 11, 14],
    order: 5,
    published: true,
  },
];
