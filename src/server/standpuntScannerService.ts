import { GoogleGenAI } from "@google/genai";
import {
  CouncilAgendaTopic,
  CouncilDocument,
  MatchedStandpunt,
  DocumentMatchedStandpunt,
  TopicStandpuntSummary,
  StandpuntStance,
  OtherPartyStanceItem,
  OtherPartyStanceType,
} from "../types/council.js";
import { hoofdstukken, Hoofdstuk, Standpunt } from "../data/partijprogramma.js";
import { getOtherPartiesManifestoPromptContext } from "../data/otherPartiesPrograms.js";
import { getCouncilDocumentContent } from "./documentTextExtractor.js";
import { getDbFromSqlite, saveDbToSqlite, persistSqlite } from "./sqliteDatabase.js";
import {
  getEffectivePartySettings,
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
} from "./partySettingsService.js";
import {
  matchStandpuntenForTopic,
  matchOtherPartiesForTopic,
  matchOtherPartiesForDocument,
  getOtherPartyStanceLabel,
  formatBrandingPartyLabel,
  applyPartyBrandingToText,
  hasExactPhrase,
  isGenericNoiseWord,
  passesStandpointDomainGuard,
} from "../lib/standpuntMatcher.js";

const DEFAULT_STANDPUNT_GEMINI_MODEL =
  process.env.GEMINI_STANDPUNT_MODEL && !/^gemini-(?:1\.[05]|2\.[05])/i.test(process.env.GEMINI_STANDPUNT_MODEL.trim())
    ? process.env.GEMINI_STANDPUNT_MODEL.trim()
    : "gemini-3.5-flash-lite";
const AI_SCAN_ADJUSTED_BY = "Gemini AI (Document Scan)";

// Lazy Gemini Client
let geminiClient: GoogleGenAI | null = null;
function getGemini(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_FREE_API_KEY || process.env.GEMINI_API_KEY || "").trim();
  if (!geminiClient && apiKey) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return geminiClient;
}

/**
 * Compact representation of the 10 chapters and their standpoints for prompt context
 */
function getProgrammaContext(): string {
  const lines: string[] = [];
  for (const h of hoofdstukken) {
    lines.push(`\n### HOOFDSTUK ${h.nr}: ${h.titel.toUpperCase()}`);
    for (const s of h.standpunten) {
      lines.push(`- H${h.nr}.${s.nr}: "${s.titel}" -> ${s.standpunt}`);
    }
  }
  return lines.join("\n");
}

/**
 * Deeply scan the documents (stukken) belonging to a council topic
 * and match ALL relevant party standpoints (multiple standpoints allowed and encouraged)
 * as well as the 8 other council parties' stances based strictly on their 2026-2030 manifestos.
 */
export async function scanTopicDocumentsAndMatchStandpunten(
  topic: CouncilAgendaTopic,
  dbInstance?: any
): Promise<{
  success: boolean;
  topic: CouncilAgendaTopic;
  matchedStandpunten: MatchedStandpunt[];
  summary: TopicStandpuntSummary;
  message: string;
}> {
  console.log(`[STANDPUNT SCANNER] Start scannen van stukken voor agendapunt: "${topic.title}" (ID: ${topic.id})`);

  // Step 1: Scan and extract text from attached documents (stukken)
  const docContents: { doc: CouncilDocument; textExcerpt: string }[] = [];
  const documents = topic.documents || [];

  for (const doc of documents) {
    try {
      const fullText = await getCouncilDocumentContent(doc);
      if (fullText && fullText.trim().length > 0) {
        // Take up to 4,000 characters of meaningful content per document
        const cleaned = fullText.replace(/\s+/g, " ").trim();
        const excerpt = cleaned.length > 4000 ? cleaned.slice(0, 4000) + "... [vervolg weggelaten]" : cleaned;
        docContents.push({ doc, textExcerpt: excerpt });
      } else {
        docContents.push({
          doc,
          textExcerpt: `[Geen directe tekst beschikbaar; documenttitel: ${doc.title}]`,
        });
      }
    } catch (docErr: any) {
      console.warn(`[STANDPUNT SCANNER] Kon tekst niet extraheren voor ${doc.title}:`, docErr?.message || docErr);
      docContents.push({
        doc,
        textExcerpt: `[Documenttitel: ${doc.title}]`,
      });
    }
  }

  const partySettings = getEffectivePartySettings();
  const branding = getStandpuntBrandingContext(partySettings);
  const partyLabel = formatBrandingPartyLabel(branding);
  const partyName = partySettings.partyName;
  const municipalityName = partySettings.municipalityName || "de gemeente";
  const activeOtherParties = getEffectiveOtherPartiesManifestos();
  const otherPartyIdsList = activeOtherParties.map((p) => p.partyId);
  const otherPartyIdsQuoted = otherPartyIdsList.map((id) => `"${id}"`).join(" | ") || '""';

  const extraDocumentTexts: Record<string, string> = {};
  for (const dc of docContents) {
    if (
      dc.textExcerpt &&
      !dc.textExcerpt.startsWith("[Geen directe tekst") &&
      !dc.textExcerpt.startsWith("[Documenttitel:")
    ) {
      extraDocumentTexts[dc.doc.title] = dc.textExcerpt;
    }
  }

  const fullScannedText = [
    topic.title || "",
    topic.description || "",
    topic.category || "",
    ...docContents.map((d) => `${d.doc.title} ${extraDocumentTexts[d.doc.title] || ""}`),
  ].join(" ");

  const ai = getGemini();
  let aiMatched: MatchedStandpunt[] | null = null;
  let aiSummary: TopicStandpuntSummary | null = null;
  let aiOtherParties: OtherPartyStanceItem[] | null = null;

  if (ai) {
    try {
      const docsFormatted = docContents
        .map(
          (d, idx) =>
            `--- DOCUMENT ${idx + 1}: "${d.doc.title}" (Bestandstype: ${d.doc.fileType || "PDF"}) ---\n${d.textExcerpt}\n`
        )
        .join("\n");

      const otherPartiesPromptDirective =
        activeOtherParties.length > 0
          ? `2. Analyseer daarnaast voor ELK van de ${activeOtherParties.length} geconfigureerde andere raadsfracties (${otherPartyIdsList.join(", ")}) hoe zij op basis van hun aangeleverde verkiezingsprogramma tegenover dit onderwerp staan. Gebruik UITSLUITEND de hieronder aangeleverde passages uit hun verkiezingsprogramma's (kies per partij het best passende 'matchedPassageId', of zet 'stance' op "geen_standpunt" als het programma van die partij niets specifieks over dit onderwerp zegt. Verzin NOOIT zelf citaten!).`
          : `2. Er zijn op dit moment geen andere raadsfracties geconfigureerd; geef voor 'otherParties' een lege array [] terug.`;

      const otherPartiesRule3 =
        activeOtherParties.length > 0
          ? `3. POSITIES VAN DE ${activeOtherParties.length} ANDERE PARTIJEN ('otherParties'):
   - Geef voor alle ${activeOtherParties.length} partijen (${otherPartyIdsList.map((id) => `"${id}"`).join(", ")}) een object terug.
   - Als een passage uit het verkiezingsprogramma van die partij aantoonbaar en inhoudelijk aansluit op dit agendapunt, geef dan het exacte 'matchedPassageId' op en kies 'stance' ("positief", "negatief" of "genuanceerd") met een feitelijke 'explanation'.
   - Als het verkiezingsprogramma van een partij géén concreet inhoudelijk aanknopingspunt heeft voor dit onderwerp, zet 'stance' dan op "geen_standpunt" en 'matchedPassageId' op "". Koppel nooit alleen op een losse plaatsnaam (zoals Giethoorn of Blokzijl).`
          : `3. POSITIES ANDERE PARTIJEN ('otherParties'): geef een lege lijst [] terug.`;

      const prompt = `Je bent de politiek strateeg en fractiespecialist van '${partyLabel}', een lokale politieke partij in de gemeenteraad van ${municipalityName}.

OPDRACHT:
1. Voer een INTEGRALE, ZEER KRITISCHE EN SECURE politieke analyse uit over het onderstaande raadsonderwerp en ALLE bijbehorende officiële raadsstukken en bijlagen. Koppel op basis van de inhoud van de stukken de relevante standpunten uit het verkiezingsprogramma van ${partyName}.
${otherPartiesPromptDirective}

CRUCIALE ANALYTISCHE DIRECTIEVEN:
1. STRIKTE PRECISIE & GEEN VERGEZOCHTE KOPPELINGEN:
   - Koppel UITSLUITEND standpunten die aantoonbaar en inhoudelijk direct geraakt worden door dit voorstel of deze stukken.
   - Liever 0 of 1 tot 3 spijkerhard onderbouwde standpunten dan één vergezocht of kunstmatig standpunt.
   - Koppel NOOIT op basis van losse generieke woorden (zoals 'aanpak', 'beleid', 'gericht', 'veilig', 'controle', 'centrum', 'zorg') of losse plaatsnamen (zoals 'Giethoorn', 'Blokzijl' of 'Steenwijkerland').
   - Geef bij een puur procedureel agendapunt (zoals opening, ingekomen stukken, mededelingen, vaststellen agenda of sluiting) altijd een lege lijst [] terug voor 'standpunten'.
2. BRONVERMELDING & FEITELIJKE CITATEN:
   - Verwijs in 'sourceDocumentTitles' uitsluitend naar exacte documenttitels uit de lijst hieronder die dit standpunt daadwerkelijk raken.
   - Geef een concrete, letterlijke passage of cijfer/feit ('citedPassage') uit de gescande stukken die aantoont waarom dit standpunt van toepassing is.
${otherPartiesRule3}

GEGEVENS AGENDAPUNT:
- Titel: "${topic.title}"
- Categorie: "${topic.category || "Algemeen"}"
- Vergadering: "${topic.meetingTitle || `Gemeenteraad ${municipalityName}`}" (${topic.meetingDateDisplay || topic.meetingDate})
- Toelichting: "${topic.description || "Geen nadere toelichting verstrekt."}"
- Aantal bijbehorende documenten: ${documents.length}

GESCANDE VERGADERSTUKKEN EN BIJLAGEN:
${docsFormatted.length > 0 ? docsFormatted : "(Geen documenttekst beschikbaar, beoordeel op basis van titel en context)"}

OFFICIEEL VERKIEZINGSPROGRAMMA ${partyLabel.toUpperCase()}:
${applyPartyBrandingToText(getProgrammaContext(), branding)}

GECONFIGUREERDE VERKIEZINGSPROGRAMMA'S VAN ANDERE RAADSPARTIJEN (${activeOtherParties.length}):
${getOtherPartiesManifestoPromptContext(activeOtherParties)}

ANTWOORD UITSLUITEND IN DIT VALIDE JSON FORMAAT (GEEN MARKDOWN BACKTICKS OF UITLEG):
{
  "primaryStance": "positief" | "negatief" | "gemengd" | "neutraal",
  "summaryText": "Beknopte politieke fractielijn (2-3 zinnen) voor dit raadsvoorstel vanuit ${partyName}.",
  "standpunten": [
    {
      "hoofdstukNr": 1-10,
      "standpuntNr": 1-20,
      "standpuntTitel": "Exacte titel van het standpunt",
      "stance": "positief" | "negatief" | "genuanceerd",
      "explanation": "Waarom ${partyName} deze positie inneemt op basis van de feiten in de gescande stukken.",
      "relevanceScore": 65-100,
      "sourceDocumentTitles": ["Exacte titel van het document waarin dit naar voren komt"],
      "citedPassage": "Letterlijk citaat of feitelijke passage uit de gescande stukken",
      "matchedKeywords": ["specifieke_term_1", "specifieke_term_2"]
    }
  ],
  "otherParties": [
    {
      "partyId": ${otherPartyIdsQuoted},
      "matchedPassageId": "id_van_passage_of_leeg",
      "stance": "positief" | "negatief" | "genuanceerd" | "geen_standpunt",
      "explanation": "Feitelijke toelichting hoe deze partij er op basis van haar verkiezingsprogramma en de gescande stukken in staat (of vermelding dat het programma hier niets over zegt)."
    }
  ]
}`;

      console.log(`[STANDPUNT SCANNER] Verzenden prompt naar ${DEFAULT_STANDPUNT_GEMINI_MODEL} (Interactions API)...`);
      const interaction = await ai.interactions.create({
        model: DEFAULT_STANDPUNT_GEMINI_MODEL,
        input: prompt,
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
        },
      });

      const raw = interaction.output_text?.trim() || "";
      const cleanJson = raw.replace(/```json/gi, "").replace(/```/g, "").trim();

      if (cleanJson) {
        const parsed = JSON.parse(cleanJson);
        if (parsed && Array.isArray(parsed.standpunten) && parsed.standpunten.length > 0) {
          const validDocTitles = documents.map((d) => d.title || "").filter(Boolean);
          const validatedItems: MatchedStandpunt[] = [];
          const seenKeys = new Set<string>();

          for (let idx = 0; idx < parsed.standpunten.length; idx++) {
            const sp = parsed.standpunten[idx];
            const hNr = Number(sp.hoofdstukNr);
            const sNr = Number(sp.standpuntNr);
            const h = hoofdstukken.find((ch: Hoofdstuk) => ch.nr === hNr);
            const st = h?.standpunten.find((stItem: Standpunt) => stItem.nr === sNr);
            if (!h || !st) continue;

            const score = Number(sp.relevanceScore) || 0;
            if (score < 65) continue;

            const key = `${h.nr}.${st.nr}`;
            if (seenKeys.has(key)) continue;

            if (!passesStandpointDomainGuard(h.nr, st.nr, fullScannedText)) {
              console.log(
                `[STANDPUNT SCANNER] AI-koppeling H${h.nr}.${st.nr} (${st.titel}) geweigerd door domeinfilter.`
              );
              continue;
            }

            const rawSourceTitles: string[] = Array.isArray(sp.sourceDocumentTitles)
              ? sp.sourceDocumentTitles.filter((t: any) => typeof t === "string" && t.trim().length > 0)
              : [];
            const verifiedSourceTitles = rawSourceTitles
              .map((rawTitle) => {
                const normRaw = rawTitle.trim().toLowerCase();
                return validDocTitles.find((realTitle) => {
                  const normReal = realTitle.trim().toLowerCase();
                  return (
                    normReal === normRaw ||
                    (normRaw.length >= 20 && (normReal.includes(normRaw) || normRaw.includes(normReal)))
                  );
                });
              })
              .filter((t): t is string => Boolean(t));

            const cleanedKeywords = (Array.isArray(sp.matchedKeywords) ? sp.matchedKeywords : [])
              .filter((kw: any): kw is string => typeof kw === "string" && kw.trim().length >= 3)
              .map((kw) => kw.trim())
              .filter((kw) => !isGenericNoiseWord(kw));

            seenKeys.add(key);
            validatedItems.push({
              id: `${topic.id}_ai_h${h.nr}_s${st.nr}_${idx}`,
              hoofdstukNr: h.nr,
              hoofdstukTitel: h.titel,
              standpuntNr: st.nr,
              standpuntTitel: st.titel,
              standpuntText: applyPartyBrandingToText(st.standpunt, branding),
              stance: (sp.stance === "positief" || sp.stance === "negatief" || sp.stance === "genuanceerd"
                ? sp.stance
                : "genuanceerd") as StandpuntStance,
              explanation: applyPartyBrandingToText(sp.explanation || "", branding),
              relevanceScore: Math.min(100, Math.max(65, score)),
              sourceDocumentTitles: Array.from(new Set(verifiedSourceTitles)),
              citedPassage: sp.citedPassage || undefined,
              matchedKeywords: cleanedKeywords.length > 0 ? cleanedKeywords : ["Gescand uit stukken"],
              manuallyAdjusted: false,
              adjustedBy: AI_SCAN_ADJUSTED_BY,
              adjustedAt: new Date().toISOString(),
            });
          }

          if (validatedItems.length > 0) {
            aiMatched = validatedItems;
            const posCount = aiMatched.filter((m) => m.stance === "positief").length;
            const negCount = aiMatched.filter((m) => m.stance === "negatief").length;
            const genCount = aiMatched.filter((m) => m.stance === "genuanceerd").length;

            let stance: "positief" | "negatief" | "gemengd" | "neutraal" = parsed.primaryStance || "positief";
            if (!parsed.primaryStance) {
              if (negCount > 0 && posCount === 0) stance = "negatief";
              else if (posCount > 0 && negCount === 0) stance = "positief";
              else if (posCount > 0 && negCount > 0) stance = "gemengd";
            }

            aiSummary = {
              total: aiMatched.length,
              positiefCount: posCount,
              negatiefCount: negCount,
              genuanceerdCount: genCount,
              primaryStance: stance,
              summaryText:
                applyPartyBrandingToText(parsed.summaryText || "", branding) ||
                `${partyName} heeft ${aiMatched.length} relevante partijstandpunten gekoppeld na het doorscannen van de raadsstukken.`,
              keyArguments: aiMatched.map((m) => m.explanation),
            };

            console.log(
              `[STANDPUNT SCANNER] AI analyse geslaagd: ${aiMatched.length} gevalideerde standpunten gekoppeld (${posCount} pos, ${negCount} neg, ${genCount} gen)`
            );
          }
        }

        // Parse and strictly verify AI otherParties against active configured manifestos
        if (activeOtherParties.length > 0 && parsed && Array.isArray(parsed.otherParties) && parsed.otherParties.length > 0) {
          const fallbackOtherParties = matchOtherPartiesForTopic(topic, activeOtherParties);
          aiOtherParties = activeOtherParties.map((party) => {
            const aiEntry = parsed.otherParties.find((op: any) => op.partyId === party.partyId);
            if (!aiEntry) {
              return fallbackOtherParties.find((f) => f.partyId === party.partyId)!;
            }
            const verifiedPassage = (party.passages || []).find((p) => p.id === aiEntry.matchedPassageId);
            const rawStance = aiEntry.stance as OtherPartyStanceType;
            const validStance: OtherPartyStanceType =
              verifiedPassage && (rawStance === "positief" || rawStance === "negatief" || rawStance === "genuanceerd")
                ? rawStance
                : "geen_standpunt";

            if (validStance === "geen_standpunt" || !verifiedPassage) {
              return {
                partyId: party.partyId,
                partyName: party.partyName,
                partyFullName: party.partyFullName,
                stance: "geen_standpunt",
                stanceLabel: getOtherPartyStanceLabel("geen_standpunt"),
                explanation:
                  aiEntry.explanation && aiEntry.stance === "geen_standpunt"
                    ? aiEntry.explanation
                    : `Het verkiezingsprogramma van ${party.partyName} bevat geen specifiek standpunt of directe passage over dit specifieke onderwerp.`,
                verbatimQuote: undefined,
                chapterOrSection: party.programTitle,
                programPdfUrl: party.programPdfUrl,
              };
            }

            return {
              partyId: party.partyId,
              partyName: party.partyName,
              partyFullName: party.partyFullName,
              stance: validStance,
              stanceLabel: getOtherPartyStanceLabel(validStance),
              explanation: aiEntry.explanation || verifiedPassage.stanceSummary,
              verbatimQuote: verifiedPassage.verbatimQuote, // Strictly locked to real manifesto quote
              chapterOrSection: `${party.programTitle}${verifiedPassage.chapterOrSection ? ` — ${verifiedPassage.chapterOrSection}` : ""}`,
              programPdfUrl: party.programPdfUrl,
            };
          });
        }
      }
    } catch (aiErr: any) {
      console.warn("[STANDPUNT SCANNER] Fout tijdens Gemini AI document scan:", aiErr?.message || aiErr);
    }
  }

  // Step 2: Combine with preserved manual edits or fallback
  let finalMatched: MatchedStandpunt[] = [];
  const manualEdits = (topic.matchedStandpunten || []).filter(
    (m) =>
      m.manuallyAdjusted &&
      m.adjustedBy !== AI_SCAN_ADJUSTED_BY &&
      m.adjustedBy !== "Gemini 3.8 Flash (Document Scan)"
  );

  if (aiMatched && aiMatched.length > 0) {
    finalMatched = [...manualEdits];
    for (const am of aiMatched) {
      if (!finalMatched.some((m) => m.hoofdstukNr === am.hoofdstukNr && m.standpuntNr === am.standpuntNr)) {
        finalMatched.push(am);
      }
    }
  } else {
    // Deterministic fallback matching using extracted document texts when available
    const baseline = matchStandpuntenForTopic(topic, branding, extraDocumentTexts);
    finalMatched = [...manualEdits];
    for (const bm of baseline.matched) {
      if (!finalMatched.some((m) => m.hoofdstukNr === bm.hoofdstukNr && m.standpuntNr === bm.standpuntNr)) {
        finalMatched.push(bm);
      }
    }
  }

  // Step 3: Compute final counts & summary
  const positiefCount = finalMatched.filter((m) => m.stance === "positief").length;
  const negatiefCount = finalMatched.filter((m) => m.stance === "negatief").length;
  const genuanceerdCount = finalMatched.filter((m) => m.stance === "genuanceerd").length;

  let primaryStance: "positief" | "negatief" | "gemengd" | "neutraal" = "neutraal";
  let summaryText = "Geen directe partijstandpunten gekoppeld.";

  if (finalMatched.length > 0) {
    if (negatiefCount > 0 && positiefCount === 0) {
      primaryStance = "negatief";
      summaryText = `${partyName} staat KRITISCH / NEGATIEF t.a.v. dit onderwerp (${negatiefCount} ${negatiefCount === 1 ? "standpunt" : "standpunten"}).`;
    } else if (positiefCount > 0 && negatiefCount === 0) {
      primaryStance = "positief";
      summaryText = `${partyName} staat POSITIEF / VOOR t.a.v. dit onderwerp (${positiefCount} ${positiefCount === 1 ? "standpunt" : "standpunten"}).`;
    } else if (positiefCount > 0 && negatiefCount > 0) {
      primaryStance = "gemengd";
      summaryText = `Gemengde stellingname: ${positiefCount} positief, ${negatiefCount} kritisch/negatief.`;
    } else {
      primaryStance = "genuanceerd" as any;
      summaryText = `Genuanceerde fractiepositie met specifieke lokale randvoorwaarden.`;
    }
    if (aiSummary?.summaryText) {
      summaryText = aiSummary.summaryText;
    }
  }

  const finalSummary: TopicStandpuntSummary = {
    total: finalMatched.length,
    positiefCount,
    negatiefCount,
    genuanceerdCount,
    primaryStance,
    summaryText,
    keyArguments: finalMatched.map((m) => m.explanation),
  };

  const finalOtherParties: OtherPartyStanceItem[] =
    aiOtherParties && aiOtherParties.length === activeOtherParties.length
      ? aiOtherParties
      : matchOtherPartiesForTopic(topic, activeOtherParties);

  // Step 4: Map standpoints & other party stances to individual documents
  const enrichedDocuments: CouncilDocument[] = (topic.documents || []).map((doc) => {
    const docTitleLower = (doc.title || "").trim().toLowerCase();
    const docBodyText = extraDocumentTexts[doc.title] || "";
    const docCombinedText = `${doc.title || ""} ${docBodyText}`;
    const docStandpunten: DocumentMatchedStandpunt[] = [];

    for (const fm of finalMatched) {
      if (!passesStandpointDomainGuard(fm.hoofdstukNr, fm.standpuntNr, docCombinedText)) {
        continue;
      }

      const isExplicitSource =
        Array.isArray(fm.sourceDocumentTitles) &&
        fm.sourceDocumentTitles.some((st) => {
          const stNorm = (st || "").trim().toLowerCase();
          if (!stNorm) return false;
          return (
            docTitleLower === stNorm ||
            (stNorm.length >= 25 && (docTitleLower.includes(stNorm) || stNorm.includes(docTitleLower)))
          );
        });

      const specificKeywords = (fm.matchedKeywords || []).filter(
        (kw) => kw && kw !== "Gescand uit stukken" && !isGenericNoiseWord(kw)
      );
      const hasTitleKeyword = specificKeywords.some((kw) => hasExactPhrase(docTitleLower, kw));
      const bodyKeywordHits = docBodyText
        ? specificKeywords.filter((kw) => hasExactPhrase(docBodyText, kw)).length
        : 0;

      if (isExplicitSource || hasTitleKeyword || bodyKeywordHits >= 2) {
        docStandpunten.push({
          hoofdstukNr: fm.hoofdstukNr,
          standpuntNr: fm.standpuntNr,
          standpuntTitel: fm.standpuntTitel,
          stance: fm.stance,
          matchedReason: fm.explanation,
          citedPassage: fm.citedPassage,
        });
      }
    }

    // If no document-specific match was filtered, allow verified topic standpoints on main proposal doc
    const isMainProposalDoc = /raadsvoorstel|adviesnota|\b\d{4}_raad_\d+\b/i.test(docTitleLower);
    if (docStandpunten.length === 0 && isMainProposalDoc) {
      for (const fm of finalMatched.slice(0, 3)) {
        if (!passesStandpointDomainGuard(fm.hoofdstukNr, fm.standpuntNr, `${topic.title} ${docCombinedText}`)) {
          continue;
        }
        docStandpunten.push({
          hoofdstukNr: fm.hoofdstukNr,
          standpuntNr: fm.standpuntNr,
          standpuntTitel: fm.standpuntTitel,
          stance: fm.stance,
          matchedReason: fm.explanation,
          citedPassage: fm.citedPassage,
        });
      }
    }

    const docOtherParties = matchOtherPartiesForDocument(doc, topic, activeOtherParties);

    return {
      ...doc,
      matchedStandpunten: docStandpunten.length > 0 ? docStandpunten : undefined,
      otherPartiesStances: docOtherParties,
    };
  });

  // Step 5: Update topic
  topic.matchedStandpunten = finalMatched;
  topic.standpuntSummary = finalSummary;
  topic.otherPartiesStances = finalOtherParties;
  topic.documents = enrichedDocuments;

  // Step 6: Save to SQLite database
  const db = dbInstance || getDbFromSqlite();
  if (db && Array.isArray(db.councilAgendaTopics)) {
    const idx = db.councilAgendaTopics.findIndex((t: CouncilAgendaTopic) => t.id === topic.id);
    if (idx >= 0) {
      db.councilAgendaTopics[idx] = topic;
      saveDbToSqlite(db);
      try {
        persistSqlite();
      } catch (_e) {
        // ignore
      }
    }
  }

  return {
    success: true,
    topic,
    matchedStandpunten: finalMatched,
    summary: finalSummary,
    message: `Stukken succesvol doorgescand: ${finalMatched.length} partijstandpunt(en) en ${activeOtherParties.length} fractieprogramma's geanalyseerd.`,
  };
}
