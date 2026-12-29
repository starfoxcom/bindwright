### Fixed

- **The warning about huge scratch folders says when it measured them, and stays quiet once that is a day old.** At the start of a session it could show an old size as if it were current, even after the folders had been cleaned up. It now reads, for example, "held 60.2 GB when measured yesterday at 14:05". After a day it says nothing while a new measurement runs in the background, so a real warning can come one session later. A size saved by an older version has no time, so it gives no line until the next measurement.
