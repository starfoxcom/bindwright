// The text the task tools and the /task-list command show the model and the person.

// Taught on TaskUpdate's description, since the task tool itself knows no hold state.
export const HOLD_HELP =
  'To put a task ON HOLD while it waits on a decision or another task, set status "pending" and ' +
  'metadata {"hold": "<what it waits on>"}; clear it with metadata {"hold": null} (starting or ' +
  'completing the task clears it too). While a task is on hold, start its subject with "On hold: " ' +
  'and drop that prefix when the task moves again, since the task panel of the Claude app shows only ' +
  'subjects and states.'

export const COMMAND = 'task-list'
export const HINT = '[help | settings | set | phone]'
export const HELP = [
  '/task-list: keeps the task list honest and shows it in the band above the prompt.',
  '  /task-list           open the task list',
  '  /task-list settings  open the settings pane',
  '  /task-list set       change a setting: set <name> <value>; alone, list them',
  '  /task-list phone     the same as text, for phone chats',
  '  /task-list help      this list',
].join('\n')
