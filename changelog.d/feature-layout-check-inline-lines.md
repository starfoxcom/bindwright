### Fixed

- **The layout check no longer calls tightly spaced text an overlap.** A heading that wraps under a number or label at its start was reported when its line spacing was tight, even though no text covered other text. Text that really overlaps still fails, and so does text under a highlight or a painted card, or in a box that is rotated, scaled, zoomed or set vertically.
