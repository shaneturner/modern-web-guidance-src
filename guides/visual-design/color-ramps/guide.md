---
name: color-ramps
description: Dynamically generate aesthetically pleasing tints and shades from a base color, e.g. to be used in borders or hover and focus states.
web-feature-ids:
  - color-mix
  - oklab
  - relative-color
  - light-dark
---

# Generate tints and shades from a base color

Derive subtle backgrounds, borders, and interaction states from one base color, so that changing the base updates them all. Mix in Oklab: it keeps lightness steps even, and mixing with a neutral keeps the result displayable.

If the project already has design tokens for these colors, use them instead. Hand-picked ramps are better than generated ones. Otherwise, generate only the steps the UI uses, not a full 50–950 scale.

## Derive the tokens

```css
:root {
  color-scheme: light dark;
  --surface: light-dark(#fff, #16181d);
}

/* MANDATORY: list every selector that sets --brand here, not just :root.
   var() resolves where the derived token is declared, so tokens declared only on
   :root keep the root's brand color inside a subtree that overrides --brand. */
:root,
[data-brand] {
  /* Percentages are examples: tune them to the design. */

  /* Mix subtle colors with the surface, not with white, so they also work in dark mode. */
  --brand-subtle: color-mix(in oklab, var(--brand) 12%, var(--surface));
  --brand-border: color-mix(in oklab, var(--brand) 45%, var(--surface));

  /* Shift a fill away from its text color, so that contrast increases on interaction.
     This is for light text: mix with white instead if the text is dark. */
  --brand-hover: color-mix(in oklab, var(--brand), black 12%);
  --brand-active: color-mix(in oklab, var(--brand), black 24%);

  /* Focus rings and links sit on the surface, so move away from it in each scheme. */
  --brand-strong: light-dark(
    color-mix(in oklab, var(--brand), black 20%),
    color-mix(in oklab, var(--brand), white 45%)
  );
}

:root { --brand: #2563eb; }
[data-brand="violet"] { --brand: #7c3aed; }
```

- **DO NOT** generate a ramp by changing only the lightness, e.g. `oklch(from var(--brand) calc(l + 0.3) c h)`. Keeping the full chroma at very light or dark levels produces colors the screen can't show, and clipping them changes their hue and lightness unpredictably.
- **DO NOT** mix with white, black, or gray `in oklch` or `in srgb`. Use `in oklab`.

## Optional: more vivid tints

Mixing with white can look washed out. If light tints look dull, lift the lightness slightly before mixing. Skip this for hover and active states, where the extra jump in lightness is too large, and for shades.

```css
:root,
[data-brand] {
  --brand-tint: color-mix(
    in oklab,
    /* Keep this at about 0.15: larger values push saturated colors out of gamut. */
    oklch(from var(--brand) calc(l + (1 - l) * 0.15) c h),
    white 75%
  );
}
```

## Check contrast

A fixed percentage gives a different contrast ratio for each base color: a 20% darker yellow is still too light for text on white. Check the generated colors for every base color and color scheme:

- Text: at least 4.5:1 against its background (3:1 for large text).
- Focus indicators, and borders that are needed to identify a control: at least 3:1 against adjacent colors. `--brand-border` above is for decorative borders only.

If users choose the base color, you can't check it in advance. For text on a brand-colored fill, see {{ GUIDE_REF("contrast-color") }}.

## Fallback strategies

### Relative colors

{{ BASELINE_STATUS("relative-color") }}

This only affects the optional vivid tints. If your Baseline target does not support relative colors, declare the plain mix first and add the vivid version inside `@supports`. Unsupporting browsers get a slightly duller tint. The `@supports` block is required: because the value contains `var()`, an unsupported color is not discarded in favor of the earlier declaration.

```css
:root,
[data-brand] {
  --brand-tint: color-mix(in oklab, var(--brand), white 75%);

  @supports (color: oklch(from red l c h)) {
    --brand-tint: color-mix(
      in oklab,
      oklch(from var(--brand) calc(l + (1 - l) * 0.15) c h),
      white 75%
    );
  }
}
```

### light-dark()

{{ BASELINE_STATUS("light-dark") }}

If your Baseline target does not support `light-dark()`, set `--surface` and `--brand-strong` to their light values, then override them in `@media (prefers-color-scheme: dark)`, using the same selectors.
