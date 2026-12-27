### Fixed

- **An update asks about fewer conflicts beside your kept sections.** When a section between `bindwright:keep` markers sat right above or below a line the release changed, `/bindwright:update` reported a conflict, though neither side had touched the other's text. It now keeps your section and takes the release's line. It still asks when you changed that line too, or when text without markers sits there.
