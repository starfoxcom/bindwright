# Bindwright design system

The live page (`page/`) is the reference. This file holds the tokens and the rules that keep the page from reading as a generated template.

## Idea

The main page is a landing page. Most visitors do not know what a rule file or a hook is; they want Claude Code to work better on their project. The first screen has 3 to 5 seconds to say what they get, so it leads with the outcome: a plain promise, one button, and a short scene of a real session. The live page is the source of truth: when it and this file disagree, this file follows the page.

Controls feel physical, like keys on a keyboard or a synth. Color is scarce and every use has a job: the accent draws the eye, first of all to the main action. The status colors and a few more tell the review totals and the parts of the chart apart, and the scenes keep a terminal palette of their own.

## Tokens

```css
--canvas:  oklch(0.20 0.006 240);  /* page */
--panel:   oklch(0.245 0.007 240); /* raised surfaces */
--key:     oklch(0.29 0.008 240);  /* unpressed controls, hovered and selected tree rows */
--rule:    oklch(0.34 0.008 240);  /* dividers, the chosen half of a switch */
--text:    oklch(0.97 0 0);
--text-2:  oklch(0.80 0.01 240);   /* secondary text, stays readable */
--hue: 150;                         /* the accent's hue, fixed */
--accent:      oklch(0.80 0.13 var(--hue));
--accent-deep: oklch(0.62 0.13 var(--hue)); /* key underside */
--on-accent:   oklch(0.20 0.03 var(--hue)); /* text on accent */
--del:  oklch(0.72 0.15 25);  /* removed, failed */
--warn: oklch(0.85 0.14 85);  /* warning */
--info: oklch(0.74 0.13 245); /* info */
--gray: oklch(0.64 0.01 240); /* outline of the chosen option, quiet marks */
--orange: oklch(0.78 0.15 55);  /* review totals and chart only, as are the next two */
--purple: oklch(0.74 0.14 310);
--indigo: oklch(0.62 0.16 280);
```

The scenes carry their own terminal palette, defined in the `.stage` block of `scene.css`: text tones for ok, bad, warning, info and magic, the diff backgrounds, and the spinner tones. It colors only the scenes, and that block is its source.

Radii: 12 px for keys, buttons and command boxes, 18 px for panels, 12 px on the right side of the file tree's rows, fully round for switches, bars, dots, round buttons and step numbers. A box close inside another takes the outer radius minus the gap, so the copy button, 8 px inside its 12 px command box, gets 4 px. Small marks go lower: 5 px for inline code on the changelog page, 4 px for the focus ring, 3 px for the legend's color squares. The scenes draw theirs in their own scale.

## Type

- **Hubot Sans** (OFL, variable width and weight) for all interface text. Headline: weight 700, width 118%, tracking -0.03em.
- **Fragment Mono** (OFL) only inside real file contents. Never for labels.
- Fixed sizes come from five steps, set in `page/style.css`. The list gives the common uses; anything new takes the step of the closest thing already on the page:
  - `--type-xs`, 12 px: small labels, such as the note under a project's name beside its bar.
  - `--type-s`, 14 px: small buttons, column headings, code and file contents, chart rows, dates and counts, the source line and the footer.
  - `--type-m`, 16 px: running text, section intros and notes included, plus the header links, the main button and the headings of short groups.
  - `--type-l`, 19 px: the lead paragraph at the top of each page and of each release, the text of the mod on show, card headings, the group headings inside a release on the changelog page, such as "Added" and "Fixed", and the site name. A release's lead drops to 16 px on a phone.
  - `--type-xl`, 24 px: the version headings on the changelog page, and the arrows of the mod viewer.
- Only the largest text scales with the width: the page and section titles, the big figures, the "after" lines of the before and after list, and the name of the mod on show. The terminal scene scales with its own box.

## Controls

- Keys have a bottom lip (`inset 0 -3px 0`) and press down 2 px on `:active`.
- `--accent` fills the primary button and the link that skips to the content. Beyond those it fills only marks: the one beside the site name, the install step numbers, the dot of the mod on show, and the part of each bar that passed the first review, with its square in the legend. A switch marks its chosen half with the `--rule` tone, a `--gray` outline and full-strength text, never with the accent. The outline carries the 3:1 contrast that the tone alone does not reach.
- The selected file in the tree gets the same `--gray` outline on the `--key` tone, which rows also show under the pointer, with heavier text and never a bar along one edge.

## Layout

- First screen (desktop): the promise, one line under it, the primary button and the scene beside them, with a switch between the desktop app and the terminal. Nothing technical: no file names, paths or setting keys.
- Then, in order: what changes, each one outcome in plain words; what away mode does, beside a board of three sessions; what a setup writes, as a file tree and preview; what it caught in real projects; the mods; and the install commands last.
- Mobile: one column, the scene right after the headline, before the button. In the file view, folders fold and a tapped file opens full width with a way back to the list.

## Rules that keep it from looking generated

- No tracked all-caps labels, no middle-dot metadata strings, no monospace labels, no arrows appended to links.
- No gradients, glows, glass, or dot-grid backgrounds.
- Motion is quiet: outside the drawn terminal scenes it only confirms a state change (key press, switch, file tree update). Nothing fades in, counts up or grows because the page loaded or was scrolled. With `prefers-reduced-motion`, nothing animates.
- Copy is plain, sentence case, specific. No em dashes, no "it's not X, it's Y", no aspirational filler.
- Every color has a job. If a color has no job named in this file, remove it.

## Accessibility

- Text contrast at least 4.5:1, control boundaries and focus rings at least 3:1.
- Targets at least 24 by 24 px.
- Visible focus ring in `--accent`.
- Sticky bars use `scroll-padding` so focused controls are never hidden.
- Status changes ("Preview updated: 24 files", "Link copied") go through `role="status"`.
