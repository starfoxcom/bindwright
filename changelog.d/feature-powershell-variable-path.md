### Fixed

- **The guards read more PowerShell paths that start with a variable.** A release command with a file such as `$env:TEMP\app.zip` outside quotes is no longer refused as syntax the parser cannot read. That holds for a path of letters, digits and `_ . \ / $ : ~ + = @ % -`. One with any other character, or joined to a quote, a bracket or a redirect, is still refused, as is any in a command with a backtick, `--%`, a carriage return on its own or a space character other than space and tab: put it in double quotes.
