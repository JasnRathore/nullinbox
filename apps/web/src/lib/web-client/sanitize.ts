import DOMPurify from "dompurify";

const ALLOWED_TAGS = [
  "p", "br", "hr", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "s", "del", "blockquote", "pre", "code", "a",
  "table", "thead", "tbody", "tr", "th", "td",
];

/**
 * The browser-side sanitizer. It mirrors the native `ammonia` allowlist in
 * docs/DATA_MODEL.md: scripts, styles, images, and inline styles are removed,
 * and links get `rel="noopener noreferrer"`.
 */
export function sanitizeHtml(html: string): string {
  if (typeof window === "undefined") return "";

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      node.setAttribute("rel", "noopener noreferrer");
    }
  });

  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ["href", "rel", "colspan", "rowspan"],
    ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i,
    FORBID_TAGS: [
      "script", "style", "iframe", "object", "embed", "form",
      "img", "picture", "source", "svg",
    ],
    FORBID_ATTR: ["style", "src", "srcset", "poster"],
  });
}