### Fixed

- **An update now offers the newer project kinds to a project saved as other (#1954).** A project whose review-counts kind was saved as other before 8.18.0 kept it through every update, since the update asked only projects with no kind saved. The update now runs setup's help for other once for such a project, so it can pick one of the newer kinds, describe itself, or leave the counts; a kind picked since, or other with the person's own words, is not asked again.
