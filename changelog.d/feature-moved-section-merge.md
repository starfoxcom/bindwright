### Fixed

- **An update follows a section you moved.** When you had moved a section of a Markdown file elsewhere in the same file without editing it, and a release changed that section, `/bindwright:update` reported a clash at its old place. The new text now goes where you moved the section. A section you also edited still comes back as a clash.
