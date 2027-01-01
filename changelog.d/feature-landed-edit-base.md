### Fixed

- **An update no longer raises clashes over text your workflow files already have.** A file that ships in a later PR, such as a review workflow, can land with a line of your own in it. The next update then compared it with a base one or more releases too old, so it reported clashes over lines that were already there and kept the old base in the record. It now compares such a file with whichever recorded text your copy is closer to, and with the older one when it cannot tell, so a change that has not landed yet is still offered (#2405).
