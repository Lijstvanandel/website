import { safeOutboundPostJson } from "./safeOutboundFetch.js";
import type { RadarClusterRecord } from "./motieRadarDecisionEngine.js";
import { resolveTargetMunicipalityName } from "./raadkijkerSyncService.js";
import { getEffectivePartySettings } from "./partySettingsService.js";

// ============================================================================
// OPTIONELE GRATIS LLM-ADAPTER (STANDAARD UITGESCHAKELD)
// Werkt alleen als FREE_LLM_BASE_URL expliciet is ingesteld in .env (bijv.
// Groq free tier, Mistral free tier, OpenRouter :free, of lokale Ollama).
// Gebruikt nooit betaalde AI-API's en leest FREE_LLM_BASE_URL uitsluitend uit
// server-side omgevingsvariabelen.
// ============================================================================

export class FreeLlmNotConfiguredError extends Error {
  constructor(
    message = "Optionele AI-conceptmotie staat uit: stel FREE_LLM_BASE_URL (bijv. een gratis OpenAI-compatibele endpoint of lokale Ollama) in via .env om deze functie te activeren."
  ) {
    super(message);
    this.name = "FreeLlmNotConfiguredError";
  }
}

export interface FreeLlmDraftMotionResult {
  titel: string;
  constaterende: string[];
  overwegende: string[];
  verzoekt: string[];
  toelichting: string;
  volledigeTekst: string;
  municipalityName: string;
  partyName: string;
  model: string;
  generatedAt: string;
}

export interface FreeLlmDraftDeps {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  postJson?: typeof safeOutboundPostJson;
  municipalityName?: string;
  partyName?: string;
}

export function isFreeLlmConfigured(explicitBaseUrl?: string): boolean {
  const raw = String(explicitBaseUrl ?? process.env.FREE_LLM_BASE_URL ?? "").trim();
  return raw.length > 0;
}

function buildChatCompletionsUrl(rawBaseUrl: string): string {
  const clean = rawBaseUrl.trim().replace(/\/+$/, "");
  if (clean.endsWith("/chat/completions")) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

function parseDraftJsonOrFallback(
  rawContent: string,
  cluster: RadarClusterRecord,
  municipalityName: string,
  partyName: string,
  model: string
): FreeLlmDraftMotionResult {
  const generatedAt = new Date().toISOString();
  const trimmed = String(rawContent || "").trim();

  // Attempt to extract JSON object (either raw or fenced in ```json ... ```)
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const titel = String(parsed.titel || parsed.title || cluster.canonicalTitle).trim();
      const constaterende = Array.isArray(parsed.constaterende)
        ? parsed.constaterende.map((s: any) => String(s).trim()).filter(Boolean)
        : [];
      const overwegende = Array.isArray(parsed.overwegende)
        ? parsed.overwegende.map((s: any) => String(s).trim()).filter(Boolean)
        : [];
      const verzoekt = Array.isArray(parsed.verzoekt)
        ? parsed.verzoekt.map((s: any) => String(s).trim()).filter(Boolean)
        : [];
      const toelichting = String(parsed.toelichting || "").trim();

      const fullLines = [
        `MOTIE: ${titel}`,
        `Indiener: ${partyName} — Gemeenteraad ${municipalityName}`,
        "",
        "De gemeenteraad van " + municipalityName + ", in vergadering bijeen,",
        "",
        "Constaterende dat:",
        ...constaterende.map((c: string) => `- ${c}`),
        "",
        "Overwegende dat:",
        ...overwegende.map((o: string) => `- ${o}`),
        "",
        "Verzoekt het college van burgemeester en wethouders:",
        ...verzoekt.map((v: string) => `- ${v}`),
        "",
        "En gaat over tot de orde van de dag.",
      ];

      return {
        titel,
        constaterende,
        overwegende,
        verzoekt,
        toelichting,
        volledigeTekst: fullLines.join("\n"),
        municipalityName,
        partyName,
        model,
        generatedAt,
      };
    } catch {
      // Fall through to plain-text wrapper
    }
  }

  return {
    titel: cluster.canonicalTitle,
    constaterende: [],
    overwegende: [],
    verzoekt: [],
    toelichting: "Concept gegenereerd als vrije tekst door optionele gratis LLM-adapter.",
    volledigeTekst: trimmed || `Conceptmotie voor ${municipalityName}: ${cluster.canonicalTitle}`,
    municipalityName,
    partyName,
    model,
    generatedAt,
  };
}

export async function draftSteenwijkerlandMotion(
  cluster: RadarClusterRecord,
  fullMotionText?: string | null,
  deps?: FreeLlmDraftDeps
): Promise<FreeLlmDraftMotionResult> {
  const baseUrl = String(deps?.baseUrl ?? process.env.FREE_LLM_BASE_URL ?? "").trim();
  if (!baseUrl) {
    throw new FreeLlmNotConfiguredError();
  }

  const apiKey = String(deps?.apiKey ?? process.env.FREE_LLM_API_KEY ?? "").trim();
  const model =
    String(deps?.model ?? process.env.FREE_LLM_MODEL ?? "").trim() || "llama-3.1-8b-instant";

  const municipalityName =
    String(deps?.municipalityName || "").trim() || resolveTargetMunicipalityName();

  let partyName = String(deps?.partyName || "").trim();
  if (!partyName) {
    try {
      partyName = getEffectivePartySettings()?.partyName || "Onafhankelijk Steenwijkerland";
    } catch {
      partyName = "Onafhankelijk Steenwijkerland";
    }
  }

  const endpointUrl = buildChatCompletionsUrl(baseUrl);
  const standpuntContext = cluster.matchedStandpunten
    .slice(0, 4)
    .map((s) => `- H${s.hoofdstukNr}.${s.standpuntNr} ${s.titel}: ${s.explanation}`)
    .join("\n");

  const overlapContext = cluster.localPartyOverlaps
    .slice(0, 5)
    .map((p) => `- ${p.partyName} (${p.stance}): ${p.summary}`)
    .join("\n");

  const sourceExcerpt = fullMotionText
    ? String(fullMotionText).trim().slice(0, 3500)
    : "Geen volledige voorbeeldtekst beschikbaar; baseer de conceptmotie op het onderwerp en de gemeentelijke context.";

  const systemPrompt = [
    `Je bent een nuchtere, juridisch zorgvuldige Nederlandse raadsgriffier/fractieondersteuner voor ${partyName} in de gemeente ${municipalityName}.`,
    "Schrijf een concrete, raadsbrede en uitvoerbare Nederlandse gemeenteraadsmotie op basis van het landelijke cluster.",
    "Antwoord UITSLUITEND met een geldig JSON-object met exact deze sleutels:",
    '{"titel": string, "constaterende": string[], "overwegende": string[], "verzoekt": string[], "toelichting": string}',
  ].join(" ");

  const userPrompt = [
    `Doelgemeente: ${municipalityName}`,
    `Indienende fractie: ${partyName}`,
    `Landelijk motie-cluster: ${cluster.canonicalTitle}`,
    `Aangenomen in ${cluster.municipalityCount} gemeenten (gemiddeld ${cluster.avgSupportPct}% voor).`,
    standpuntContext ? `Relevante partijstandpunten:\n${standpuntContext}` : "",
    overlapContext ? `Aansluiting lokale fracties:\n${overlapContext}` : "",
    `Voorbeeldtekst uit andere gemeente:\n${sourceExcerpt}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const postJson = deps?.postJson ?? safeOutboundPostJson;
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const response = await postJson(endpointUrl, {
    body: {
      model,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    },
    headers,
    timeoutMs: 30_000,
    maxBytes: 2 * 1024 * 1024,
    allowLoopbackHttp: true, // Safe: URL comes strictly from server-side process.env.FREE_LLM_BASE_URL
  });

  if (!response.ok) {
    const bodyPreview = (await response.text().catch(() => "")).slice(0, 240);
    throw new Error(
      `Optionele LLM-endpoint gaf HTTP ${response.status} terug${bodyPreview ? `: ${bodyPreview}` : "."}`
    );
  }

  const payload = await response.json<any>();
  const content = String(
    payload?.choices?.[0]?.message?.content ?? payload?.message?.content ?? ""
  ).trim();

  if (!content) {
    throw new Error("Optionele LLM-endpoint leverde een leeg antwoord terug.");
  }

  return parseDraftJsonOrFallback(content, cluster, municipalityName, partyName, model);
}
