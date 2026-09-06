/**
 * Reads every visible character of the real page, and where it sits.
 *
 * This is what lets the opening assemble into the actual homepage rather than
 * into a drawing of one: the flyers land on the exact pixel their character
 * occupies, so when the overlay lifts nothing moves.
 *
 * Measured with a Range per character. That is thousands of rect reads, but
 * they happen ONCE against a layout that is already settled, and it is the only
 * way to get true positions through wrapping, ellipsis, letter-spacing and the
 * mix of font sizes on the page. Cheaper tricks — dividing a node's width by
 * its length — quietly lie the moment a line wraps.
 */

export interface PageGlyph {
  ch: string;
  /** Centre of the character, in viewport pixels. */
  x: number;
  y: number;
  /** Canvas font shorthand and fill, already resolved. */
  font: string;
  color: string;
}

export interface CollectOptions {
  /** Stop after this many, so a huge page cannot stall the opening. */
  limit?: number;
  /** Elements to skip entirely, e.g. the overlay doing the drawing. */
  skip?: readonly Element[];
}

const DEFAULT_LIMIT = 7000;

/**
 * Layers that are texture rather than interface.
 *
 * The backdrop alone is a nine-thousand character noise field. Left in, it eats
 * the entire budget before the walker ever reaches a label or a button, and the
 * opening assembles a screen of static instead of the page.
 */
const DECORATIVE = ['.ascii-backdrop', '.crt-noise', '.reaction-layer', '.boot'];

/** Below this, a character is not worth the cost of flying it in. */
const MIN_VISIBLE_OPACITY = 0.25;

/**
 * Whether text under this element is actually worth looking at.
 *
 * Opacity has to be accumulated up the tree, not read off the element. On a
 * phone the portrait is a backdrop inside a `0.16` ancestor while reporting an
 * opacity of 1 itself — so a naive check flies in three thousand characters
 * nobody can see, and spends the whole budget doing it.
 */
function effectiveOpacity(element: Element, root: Element): number {
  let opacity = 1;
  let node: Element | null = element;
  while (node && node !== root.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.visibility === 'hidden' || style.display === 'none') return 0;
    opacity *= Number.parseFloat(style.opacity) || 0;
    if (opacity < MIN_VISIBLE_OPACITY) return opacity;
    node = node.parentElement;
  }
  return opacity;
}

/** Fully transparent text contributes nothing to look at. */
function hasVisibleColour(style: CSSStyleDeclaration): boolean {
  // rgba(...) with a zero alpha.
  return !/rgba?\([^)]*,\s*0(\.0+)?\s*\)$/.test(style.color);
}

export function collectPageGlyphs(
  root: Element,
  { limit = DEFAULT_LIMIT, skip = [] }: CollectOptions = {},
): PageGlyph[] {
  const excluded = [
    ...skip,
    ...DECORATIVE.flatMap((selector) => [...document.querySelectorAll(selector)]),
  ];
  const out: PageGlyph[] = [];
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.nodeValue;
      if (!text || !text.trim()) return NodeFilter.FILTER_REJECT;

      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      for (const element of excluded) {
        if (element.contains(parent)) return NodeFilter.FILTER_REJECT;
      }

      const style = window.getComputedStyle(parent);
      if (!hasVisibleColour(style)) return NodeFilter.FILTER_REJECT;
      return effectiveOpacity(parent, root) >= MIN_VISIBLE_OPACITY
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });

  // Style lookups dominate the cost otherwise; one per element is plenty.
  const styleCache = new Map<Element, { font: string; color: string }>();
  const range = document.createRange();

  let node = walker.nextNode();
  while (node && out.length < limit) {
    const text = node.nodeValue ?? '';
    const parent = node.parentElement;
    if (!parent) {
      node = walker.nextNode();
      continue;
    }

    let styling = styleCache.get(parent);
    if (!styling) {
      const computed = window.getComputedStyle(parent);
      styling = {
        // `font` shorthand can come back empty in some engines; build it.
        font: `${computed.fontStyle} ${computed.fontWeight} ${computed.fontSize}/${computed.lineHeight} ${computed.fontFamily}`,
        color: computed.color,
      };
      styleCache.set(parent, styling);
    }

    for (let i = 0; i < text.length && out.length < limit; i += 1) {
      const ch = text[i];
      if (!ch || ch === ' ' || ch === '\n' || ch === '\t') continue;

      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();

      // Off-screen, collapsed, or clipped to nothing: not worth flying in.
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.bottom < 0 || rect.top > viewportH) continue;
      if (rect.right < 0 || rect.left > viewportW) continue;

      out.push({
        ch,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        font: styling.font,
        color: styling.color,
      });
    }

    node = walker.nextNode();
  }

  range.detach();
  return out;
}
