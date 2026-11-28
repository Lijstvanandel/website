export interface SpeerpuntItem {
  id: string;
  title: string;
  description: string;
  imageUrl: string;
  hoofdstukNr: number;
  standpuntNrs: number[];
  order: number;
  published: boolean;
  createdAt?: string;
  updatedAt?: string;
}
