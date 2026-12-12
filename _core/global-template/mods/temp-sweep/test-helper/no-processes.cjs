// Test preload: the sweep sees no running Claude Code process, whatever runs on the test machine.
'use strict'

const path = require('path')

const listing = require.resolve(path.join(__dirname, '..', 'scripts', 'processes.cjs'))
require(listing).listClaudeProcesses = () => []
