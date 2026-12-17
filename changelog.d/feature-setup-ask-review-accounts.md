### Fixed

- **Setup asks how many Claude accounts the reviews run on, even with the recommended answers.** Picking "Recommended for everything" used to take one account without asking, so someone with two or more accounts got the token command for one. The count has no safe default, so setup now always asks it when the reviews use the subscription.
