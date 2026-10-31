import { describe, expect, it } from "vitest";

import styles from "./styles.css?raw";

/** The rules of `css` without its comments, so a commented-out rule never counts. */
function code(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The body of the first `@media` block whose query contains `query`. */
function mediaBlock(stylesheet: string, query: string): string {
  const css = code(stylesheet);
  const at = css.indexOf(query);
  if (at < 0) throw new Error(`no @media block for ${query}`);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed @media block for ${query}`);
}

describe("page styles", () => {
  it("motion_stops_when_reduced", () => {
    const reduced = mediaBlock(styles, "prefers-reduced-motion: reduce");
    // !important: the state selectors that start the motion are more specific than a
    // rule covering every part of the head, so a plain override would lose.
    expect(reduced).toMatch(/\.agent-head \*\s*\{[^}]*animation:\s*none\s*!important/);
  });

  it("wide_content_scrolls_in_the_card", () => {
    for (const selector of ["pre", "table"]) {
      const rule = new RegExp(`\\.markdown ${selector}\\s*\\{([^}]*)\\}`).exec(code(styles));
      expect(rule, selector).not.toBeNull();
      expect(rule![1]).toMatch(/max-width:\s*100%/);
      expect(rule![1]).toMatch(/overflow-x:\s*auto/);
    }
  });

  it("the_page_stays_light", () => {
    expect(styles).toMatch(/color-scheme:\s*light;/);
    expect(styles).toMatch(/--sb-bg:\s*var\(--sb-paper\);/);
    expect(styles).not.toContain("prefers-color-scheme: dark");
  });

  it("the_composer_shares_the_column", () => {
    const css = code(styles);
    expect(css).toMatch(/--column:\s*45rem;/);
    const shared = /\.conversation,\s*\.empty,\s*\.composer\s*\{([^}]*)\}/.exec(css);
    expect(shared).not.toBeNull();
    expect(shared![1]).toMatch(/max-width:\s*var\(--column\)/);
    const field = /\.composer textarea\s*\{([^}]*)\}/.exec(css);
    expect(field).not.toBeNull();
    // 16 px or more, so a phone does not zoom in when the field takes focus.
    expect(field![1]).toMatch(/font-size:\s*1rem/);
  });
});
