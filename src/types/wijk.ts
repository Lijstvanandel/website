export interface WijkSocials {
  facebook?: string;
  instagram?: string;
  linkedin?: string;
  twitter?: string;
  telegram?: string;
  tiktok?: string;
}

export interface WijkVertegenwoordiger {
  voornaam: string;
  achternaam: string;
  fotoUrl?: string;
  beschrijving: string;
  email: string;
  rol?: string; // "Wijkvertegenwoordiger" | "Kernvertegenwoordiger"
  socials: WijkSocials;
}

export interface LinkedWijkCouncilTopic {
  id: string;
  title: string;
  meetingTitle?: string;
  meetingDate?: string;
  meetingType?: string;
  source?: string;
  sourceUrl?: string;
  documentCount?: number;
  documents?: Array<{
    title: string;
    url?: string;
    localUrl?: string;
  }>;
  assignedToName?: string;
}

export interface WijkItem {
  id?: string;
  slug: string;
  naam: string;
  type: "Wijk" | "Kern" | string;
  gemeente: string;
  cbsWijkCode?: string;
  bannerUrl?: string;
  heroBannerUrl?: string;
  beschrijving?: string;
  keywords?: string[];
  councilTopicCount?: number;
  linkedCouncilTopics?: LinkedWijkCouncilTopic[];
  vertegenwoordiger?: WijkVertegenwoordiger | null;
  updatedAt?: string;
}
