import { mathToSpeechText } from "@/utils/mathRenderer";

/**
 * Finds the external HTML source ONLY when a dataproduct embed is explicitly
 * an interactive article/dossier (data-type="article" or "interactive_article").
 * Interactive maps, charts, and data widgets are intentionally ignored so their
 * UI labels, legends, and HTML markup are never read aloud or counted as prose.
 */
export function extractEmbeddedInteractiveArticleSrc(html: string): string | null {
  if (!html || typeof html !== "string") return null;

  const tagRegex = /<div\b[^>]*data-dataproduct=["']true["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    const openingTag = match[0];
    const typeMatch = openingTag.match(/data-type=["']([^"']+)["']/i);
    const dpType = typeMatch ? typeMatch[1].toLowerCase().trim() : "";
    if (dpType === "article" || dpType === "interactive_article") {
      const srcMatch = openingTag.match(/data-src=["']([^"']+\.html?)["']/i);
      if (srcMatch && srcMatch[1]) {
        return srcMatch[1].trim();
      }
    }
  }
  return null;
}

/**
 * Removes balanced HTML blocks whose opening tag matches `openTagRegex`
 * (handles nested tags of the same tagName, such as nested <div> inside
 * <div data-dataproduct="true"> or nested <span> inside .token-source__card).
 */
export function stripBalancedHtmlBlocks(
  html: string,
  tagName: string,
  openTagMatcher: (openTag: string) => boolean
): string {
  if (!html) return "";
  const lowerTag = tagName.toLowerCase();
  const tokenRegex = new RegExp(`<\\/?${lowerTag}\\b[^>]*>`, "gi");
  let result = "";
  let cursor = 0;
  let depth = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    const token = match[0];
    const isClosing = token.startsWith("</");
    const isSelfClosing = token.endsWith("/>");

    if (depth === 0) {
      if (!isClosing && openTagMatcher(token)) {
        result += html.slice(cursor, match.index) + " ";
        if (isSelfClosing) {
          cursor = match.index + token.length;
        } else {
          depth = 1;
          cursor = match.index + token.length;
        }
      }
    } else {
      if (isClosing) {
        depth--;
        if (depth === 0) {
          cursor = match.index + token.length;
        }
      } else if (!isSelfClosing) {
        depth++;
      }
    }
  }

  if (depth === 0) {
    result += html.slice(cursor);
  }
  return result;
}

const SYMBOL_ONLY_REGEX = /^[\s*†‡§↗↘→←▲▼▴▾✕✖×•ℹ|[\]\d()]+$/;

function ensureSentenceEnding(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (/[.!?:;…]$/.test(trimmed)) return trimmed;
  return `${trimmed}.`;
}

function normalizeSpokenWhitespaceAndSymbols(raw: string): string {
  return raw
    .replace(/\[dataproduct:[^\]]*\]/gi, " ")
    .replace(/[↗↘▲▼▴▾✕✖★☆]/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/([.!?])\s*\./g, "$1")
    .replace(/,\s*\./g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts clean, natural Dutch prose from article HTML for speech synthesis
 * and MP3 audio export. Completely excludes:
 * - Interactive dataproducts (maps, charts, widgets, placeholders)
 * - Iframes, scripts, styles, SVGs, forms, buttons, navs, details
 * - Hidden inline source/sidenote/infocard popups and decorative markers (*, ↗, ▼, ✕)
 */
export function extractReadableSpeechFromHtml(html: string): string {
  if (!html || typeof html !== "string") return "";

  if (typeof window !== "undefined" && typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, "text/html");
      const root = doc.body;
      if (!root) return "";

      // 1. Remove dataproducts, embeds, non-prose chrome, and hidden source cards
      const removeSelectors = [
        "[data-dataproduct]",
        ".data-product-container",
        ".dataproduct-embed",
        ".interactive-dataproduct",
        "iframe",
        "script",
        "style",
        "noscript",
        "svg",
        "canvas",
        "video",
        "audio",
        "template",
        "object",
        "embed",
        "form",
        "input",
        "select",
        "textarea",
        "button",
        "nav",
        "aside",
        "details",
        ".token-source__card",
        ".sidenote-card",
        ".infocard-card",
        ".infocard-content",
        ".source-card__close",
        ".token-source__close",
        "sup.token-source__star",
        "[hidden]",
        "[aria-hidden='true']",
        ".sr-only",
        ".katex-mathml",
      ];

      root.querySelectorAll(removeSelectors.join(",")).forEach((el) => el.remove());

      // 2. Strip decorative footnote arrows/asterisks inside inline source triggers
      root
        .querySelectorAll(".token-source__trigger, .sidenote-trigger, .infocard-trigger")
        .forEach((trigger) => {
          trigger.querySelectorAll("sup, span").forEach((child) => {
            const t = (child.textContent || "").trim();
            if (!t || SYMBOL_ONLY_REGEX.test(t)) {
              child.remove();
            }
          });
        });

      // 3. Ensure natural pauses after headings, paragraphs, quotes, and list items
      const blockTags = new Set([
        "H1",
        "H2",
        "H3",
        "H4",
        "H5",
        "H6",
        "P",
        "LI",
        "BLOCKQUOTE",
        "FIGCAPTION",
        "DT",
        "DD",
        "TR",
      ]);

      root.querySelectorAll(Array.from(blockTags).join(",")).forEach((el) => {
        const text = (el.textContent || "").trim();
        if (!text) return;
        const pause = /[.!?:;…]$/.test(text) ? " " : ". ";
        el.appendChild(doc.createTextNode(pause));
      });

      const rawText = root.textContent || "";
      const withSpokenMath = mathToSpeechText(rawText);
      return normalizeSpokenWhitespaceAndSymbols(withSpokenMath);
    } catch {
      // Fall through to string-based extraction below
    }
  }

  // Fallback for non-DOM environments
  let cleaned = stripBalancedHtmlBlocks(html, "div", (tag) =>
    /data-dataproduct\s*=|data-product-container|dataproduct-embed|interactive-dataproduct/i.test(tag)
  );
  cleaned = stripBalancedHtmlBlocks(cleaned, "span", (tag) =>
    /token-source__card|sidenote-card|infocard-card|infocard-content|\bhidden\b/i.test(tag)
  );
  cleaned = stripBalancedHtmlBlocks(cleaned, "div", (tag) =>
    /token-source__card|sidenote-card|infocard-card|infocard-content|\bhidden\b/i.test(tag)
  );
  cleaned = cleaned
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<button[\s\S]*?<\/button>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<details[\s\S]*?<\/details>/gi, " ")
    .replace(/<sup[^>]*class=["'][^"']*token-source__star[^"']*["'][^>]*>[\s\S]*?<\/sup>/gi, "")
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, "$1. ")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "$1. ")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1. ")
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, "$1. ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "en")
    .replace(/&rsquo;|&lsquo;|&#8217;|&#39;/gi, "'")
    .replace(/&ldquo;|&rdquo;|&quot;/gi, '"')
    .replace(/&mdash;|&ndash;/gi, " — ")
    .replace(/&euro;/gi, "€")
    .replace(/&hellip;/gi, "...");

  return normalizeSpokenWhitespaceAndSymbols(mathToSpeechText(cleaned));
}

/**
 * Builds the complete spoken Dutch narration for a news article (title, author,
 * lead, and readable article body), never reading interactive dataproduct HTML.
 */
export function buildArticleSpeechNarration(
  article: {
    title?: string;
    authorName?: string;
    description?: string;
    excerpt?: string;
    content?: string;
  },
  embeddedInteractiveArticleText?: string
): string {
  const parts: string[] = [];

  const title = (article.title || "").trim();
  if (title) {
    parts.push(ensureSentenceEnding(`Nieuwsbericht van Onafhankelijk Steenwijkerland: ${title}`));
  }

  const rawAuthor = (article.authorName || "").trim();
  if (rawAuthor && !rawAuthor.toLowerCase().startsWith("tempadmin")) {
    parts.push(ensureSentenceEnding(`Geschreven door ${rawAuthor}`));
  }

  const leadSource = article.description || article.excerpt || "";
  const leadText = leadSource ? ensureSentenceEnding(extractReadableSpeechFromHtml(leadSource)) : "";

  const rawContent = article.content || "";
  const isFullHtmlDoc = /<!doctype/i.test(rawContent) || /<html/i.test(rawContent);

  let bodyText = "";
  if (isFullHtmlDoc) {
    bodyText =
      (embeddedInteractiveArticleText || "").trim() ||
      extractReadableSpeechFromHtml(rawContent);
  } else {
    bodyText = extractReadableSpeechFromHtml(rawContent);
    // Only fall back to embedded interactive article text when the article body
    // itself has no real prose (i.e. it was solely a data-type="article" embed)
    if (bodyText.length < 30 && embeddedInteractiveArticleText?.trim()) {
      bodyText = embeddedInteractiveArticleText.trim();
    }
  }

  if (leadText) {
    const normLeadStart = leadText
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 60);
    const normBodyStart = bodyText
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 80);

    if (!normLeadStart || !normBodyStart.startsWith(normLeadStart)) {
      parts.push(leadText);
    }
  }

  if (bodyText) {
    parts.push(bodyText);
  }

  return normalizeSpokenWhitespaceAndSymbols(parts.join(" "));
}
