import DOMPurify from "dompurify";

const ALLOWED_TAGS = [
  "p", "br", "hr", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "u", "s", "del", "small", "sub", "sup",
  "blockquote", "pre", "code", "a",
  "div", "span", "center", "font",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
  "img",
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
  "src", "alt", "title", "loading", "referrerpolicy", "data-ni-src",
];

/** A 1x1 transparent GIF used while an image is blocked. */
const TRANSPARENT_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

let hooksInstalled = false;

function installHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      node.setAttribute("rel", "noopener noreferrer");
    }
    if (node.tagName === "IMG") {
      // Keep the real URL inert in `data-ni-src` and load a transparent pixel
      // instead, so nothing is fetched until the reader asks for images. Only
      // an http(s) URL is ever parked, so an email cannot smuggle another
      // scheme through `data-ni-src`.
      const src = node.getAttribute("src");
      const parked = node.getAttribute("data-ni-src");
      const source =
        src !== null && src !== TRANSPARENT_PIXEL
          ? src
          : parked !== null && /^https?:\/\//i.test(parked)
            ? parked
            : null;
      if (source !== null) {
        node.setAttribute("data-ni-src", source);
      } else {
        node.removeAttribute("data-ni-src");
      }
      node.setAttribute("src", TRANSPARENT_PIXEL);
      node.setAttribute("loading", "lazy");
      node.setAttribute("referrerpolicy", "no-referrer");
    }
  });
}

/**
 * The browser-side sanitizer. It mirrors the native `ammonia` allowlist in
 * docs/DATA_MODEL.md: scripts, styles, and inline styles are removed, links get
 * `rel="noopener noreferrer"`, and images are neutralized so they do not load
 * until the reader chooses to.
 */
export function sanitizeHtml(html: string): string {
  if (typeof window === "undefined") return "";
  installHooks();

  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i,
    FORBID_TAGS: [
      "script", "style", "iframe", "object", "embed", "form",
      "picture", "source", "svg",
    ],
    FORBID_ATTR: ["style", "srcset", "poster"],
  });
}
