### Fixed

- **The guards read more PowerShell paths that start with a variable.** A release command with a file such as `$env:TEMP\app.zip` outside quotes is no longer refused as syntax the parser cannot read. That holds for a path of letters, digits and `_ . \ / $ : ~ + = @ % -`. One with any other character, or joined to a quote, a bracket or a redirect, is still refused, as is any in a command with a backtick or `--%`: put it in double quotes.
- **The guards end a PowerShell word at the character U+0085, as PowerShell does.** An option behind one was read as part of the word before it.
