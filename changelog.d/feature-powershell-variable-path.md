### Fixed

- **The guards read a PowerShell path that starts with a variable.** A release or commit command with a file such as `$env:TEMP\app.zip` outside quotes is no longer refused as syntax the parser cannot read.
