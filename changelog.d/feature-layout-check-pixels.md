### Fixed

- **The layout check no longer reports two texts as overlapping when only their boxes cross,** as on a tightly spaced heading that wraps. Where two inline texts cross, it now compares captures of the painted page and reports them only when more than 1% of a text's ink is hidden. Overlapping blocks, images and controls are judged by their boxes as before.
