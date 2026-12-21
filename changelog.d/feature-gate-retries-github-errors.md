### Fixed

- **A short GitHub outage no longer ends a review.** The review gate repeats a call to GitHub that ends in a server error or a dropped connection, twice, after 2 and 5 seconds, so one failed answer no longer turns the gate red and leaves someone to run the review again by hand. A call GitHub refuses still fails at once. Creating the gate's check looks for one first, so a repeat never leaves two.
