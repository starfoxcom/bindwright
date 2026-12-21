### Fixed

- **An update no longer offers to take a newer mod back to an older version** (#2138). A mod installed from a newer release or a branch than the one the helper holds used to read as edited, and `/bindwright:update` offered to update it with yes first, which would have replaced and removed its newer files. Such a copy now reads as `newer`: the update names both versions in one line and offers nothing, and `home.py update-mod` leaves it as it is.
