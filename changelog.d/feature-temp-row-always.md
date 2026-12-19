### Changed

- **The temp-sweep row shows the temp space at any size, in MB below 1 GB (temp-sweep 1.1.0, #2062).** The row above the prompt appeared only once Claude Code's temp space passed 20 GB, and printed every size in GB to one decimal. It now shows at any size by default, with a size under 1 GB in whole MB, so a few MB read as "12 MB" rather than nothing. `warnGB` now defaults to 0 and accepts 0; a value above 0 brings back the threshold for anyone who wants one.
