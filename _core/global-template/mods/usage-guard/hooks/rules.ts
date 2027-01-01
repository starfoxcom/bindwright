// Background work to stop when sessions wrap up for a usage limit, keyed by
// the project folder name (case-insensitive). Each entry is one command run
// on the host as an argv list; a failure is ignored. This is your list: edit
// it to match your projects, and a save reloads the mod.
//
// Example (a made-up project that keeps local containers running):
//
//   'my-game': [
//     ['docker', 'compose', 'stop'],
//   ],
//
// Other projects may still be at work, so a command here stops only this
// project's own things. For local CI runners, stop each runner by its own
// service, or by its own folder when it has none: the `runners` mod's
// `hooks/rules.ts` has an example of each. `wsl --shutdown`, `Stop-Service
// actions.runner.*` and a stop by program name also end the runners of other
// projects, in the middle of their jobs, and so does `wsl --terminate` for
// those in the same distro.
//
// A set that the `runners` mod starts on demand comes back when a run waits.
// To keep it off, have a script of yours create its `<label>.hold` file, which
// that `hooks/rules.ts` describes, and then stop it. Nothing removes the file
// when the limit resets, so the set stays off, and its runs wait, until you
// press Start on the runners row or remove the file.
export const STOP_COMMANDS: Record<string, readonly (readonly string[])[]> = {}

/** The stop commands for a project root, matched on its folder name, case-insensitively. */
export function stopCommandsFor(
  root: string,
  table: Record<string, readonly (readonly string[])[]> = STOP_COMMANDS,
): readonly (readonly string[])[] {
  const folder = (root.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? '').toLowerCase()
  const key = Object.keys(table).find(k => k.toLowerCase() === folder)
  return (key && table[key]) || []
}
