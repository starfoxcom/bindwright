### Security

- **The review workflows pin the review action at v1.0.296 (#1834).** That release updates the action's dependencies that had published security advisories, writes the configuration it restores from the base branch with that branch's `.gitattributes`, and keeps Claude's file tools out of Mix's home directory. Every input the workflows pass and every output they read is unchanged. Projects get the new pin at their next update.
