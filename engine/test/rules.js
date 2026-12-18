// Bash rule matching as documented at code.claude.com/docs/en/permissions#wildcard-patterns:
// `*` matches any text including spaces, at any position; a trailing `:*` equals a trailing
// ` *`; and a trailing ` *` that is the rule's only wildcard also matches the bare command.
export const toRegex = (rule) => {
  const p = rule.replace(/:\*$/, " *");
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (p.endsWith(" *") && p.indexOf("*") === p.length - 1) return new RegExp(`^${esc(p.slice(0, -2))}( .*)?$`);
  return new RegExp("^" + p.split("*").map(esc).join(".*") + "$");
};
// Deferred placeholders are filled by setup later; blank them to parse.
export const settingsOf = (files, path) => JSON.parse(files.get(path).replace(/\{\{[A-Z0-9_]+\}\}/g, ""));
export const bashRules = (list) => list.map((r) => r.match(/^Bash\((.*)\)$/)?.[1]).filter(Boolean).map(toRegex);
