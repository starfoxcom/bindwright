### Fixed

- **A release description that Markdown would not show is refused.** The changelog script accepted a description that opens as a link or footnote definition, such as `[label]: https://example.com`, so the release section opened with nothing to read. It now refuses one like any other line that opens a Markdown block. A sentence that opens with an ordinary link still works.
