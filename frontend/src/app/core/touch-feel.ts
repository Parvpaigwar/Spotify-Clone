// Touch screens (the Android app, phone browsers): no "stuck" hover highlights.
// The stylesheets were written for a mouse (173 :hover rules). On a touch screen the browser applies :hover on tap and
// keeps it until the next tap somewhere else, so a tapped card / button stays highlighted and the app feels laggy.
// Here, once at startup and for every stylesheet added later (component styles), each selector containing :hover is
// removed from the CSSOM on devices whose primary input can't hover. Mouse / trackpad devices keep every hover effect.
// Press feedback on touch comes from :active instead (src/touch.css).

const TOUCH_ONLY = '(hover: none) and (pointer: coarse)';

/** "a:hover, :is(b, c) d" → ["a:hover", ":is(b, c) d"] (commas inside parentheses / brackets / quotes stay). */
function splitSelectors(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

type RuleParent = CSSStyleSheet | CSSGroupingRule | CSSStyleRule;

function stripRules(parent: RuleParent): void {
  let rules: CSSRuleList;
  try {
    rules = parent.cssRules; // cross-origin sheets (fonts, icons) throw: nothing of ours in them
  } catch {
    return;
  }
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i];
    if (rule instanceof CSSStyleRule) {
      if (rule.selectorText.includes(':hover')) {
        const keep = splitSelectors(rule.selectorText).filter((s) => !s.includes(':hover'));
        try {
          if (keep.length) rule.selectorText = keep.join(', ');
          else {
            parent.deleteRule(i);
            continue;
          }
        } catch {}
      }
      if (rule.cssRules?.length) stripRules(rule); // CSS nesting
    } else if ('cssRules' in rule) {
      stripRules(rule as CSSGroupingRule); // @media, @supports, @layer …
    }
  }
}

function stripSheetOf(node: Node): void {
  if (node instanceof HTMLStyleElement) {
    if (node.sheet) stripRules(node.sheet);
  } else if (node instanceof HTMLLinkElement && node.rel === 'stylesheet') {
    if (node.sheet) stripRules(node.sheet);
    node.addEventListener('load', () => node.sheet && stripRules(node.sheet), { once: true });
  }
}

let installed = false;

export function installTouchFeel(): void {
  if (installed || typeof window === 'undefined' || !window.matchMedia(TOUCH_ONLY).matches) return;
  installed = true;
  document.documentElement.classList.add('is-touch');
  for (const sheet of Array.from(document.styleSheets)) stripRules(sheet);
  // Styles that arrive later (lazy component styles, dev-server hot styles)
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(stripSheetOf);
  }).observe(document.head, { childList: true });
}
