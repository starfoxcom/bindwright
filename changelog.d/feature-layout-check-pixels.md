### Fixed

- **The layout check no longer reports two texts as overlapping when only their boxes cross,** as on a tightly spaced heading that wraps. Where two inline texts cross, it now recolours the letters of each, compares captures of the painted page, and reports the two only when letters are hidden or land on each other. Overlapping blocks, images and controls are judged by their boxes as before, and so is a text it cannot compare, such as one made only of emoji or one that is cut off, and any text on a page with web components or an endless animation.
