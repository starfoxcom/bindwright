### Fixed

- **The guards read more PowerShell paths that start with a variable.** A release command with a file such as `$env:TEMP\app.zip` outside quotes is no longer refused as syntax the parser cannot read. That holds when the whole command is plain: words of letters, digits and `_ . \ / $ : ~ + = @ % -`, text in quotes, and `;`, `|`, `&`, `2>&1` and line ends between them. A command with such a path and anything else, such as a bracket, a comma, a backtick, a comment, `$( )` or an operator on its own (`+`, `-join`), is still refused: put the path in double quotes.
