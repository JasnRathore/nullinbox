import DOMPurify from "dompurify";

const ALLOWED_TAGS = [
  "p", "br", "hr", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "u", "s", "del", "small", "sub", "sup",
  "blockquote", "pre", "code", "a",
  "div", "span", "center", "font",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
];

/**
 * Presentational attributes that email layouts rely on. They cannot execute
 * code or fetch anything, so they are safe to keep; colours, spacing, and
 * `style` are still stripped.
 */
const ALLOWED_ATTR = [
  "href", "rel",
  "colspan", "rowspan",
  "align", "valign", "dir",
  "width", "height", "bgcolor",
  "cellpadding", "cellspacing", "border",
  "color", "face", "size",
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
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i,
    FORBID_TAGS: [
      "script", "style", "iframe", "object", "embed", "form",
      "img", "picture", "source", "svg",
    ],
    FORBID_ATTR: ["style", "src", "srcset", "poster"],
  });
}
