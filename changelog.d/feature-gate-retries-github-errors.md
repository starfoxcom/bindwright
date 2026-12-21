### Fixed

- **A short GitHub outage no longer ends a review.** When GitHub answers the review gate with a server error, or the connection drops, one failed answer no longer turns the gate red and leaves someone to run the review again by hand. The gate asks for a read again after 2 and 5 seconds. For a write, it reads the check again first and works from what it finds there, so it never puts an old result over one another review wrote in the meantime. It tries three times in all, and a call GitHub refuses still fails at once.
