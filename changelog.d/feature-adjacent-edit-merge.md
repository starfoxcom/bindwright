### Fixed

- **An update asks about fewer conflicts beside your kept sections.** When a section between `bindwright:keep` markers sat right above or below lines the release changed, `/bindwright:update` reported a conflict, though neither side had touched the other's text. In a Markdown file, such as a rule or a skill, it now keeps your section and takes the release's lines. It still asks about any other conflict, such as a section in the middle of the changed lines, a line you changed too, text without markers beside the section, or any file that is not Markdown.
