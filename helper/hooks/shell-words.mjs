// Reads a shell command the way the shell does and prints each simple command with its words.
//
//   node shell-words.mjs bash|powershell < command
//
// Prints one JSON object: {"error": <the command holds syntax it could not read>, "commands":
// [[word, ...], ...], "assignments": [{"name": ..., "value": <word>}, ...]}, the commands and
// the variables they set (`A=1 git`, `export A=1`, PowerShell's `$env:A = 1`) in source
// order, nested ones (inside $( ... ) or a pipeline) included. A word is a string, or
// {"dynamic": <source text>, "prefix": <literal text before its first expansion>, "shape": <its
// text with a NUL for each expansion>,
// "canBeEmpty": <it can leave no word>, "canBeMany": <it can become several words>} when the
// shell builds it at run time (a variable, a
// substitution, a glob), so its value cannot be known before it runs. A bash command word with
// braces that expand also carries "hasBraces": true, and one whose braces hold only plain text
// "braces": [<each word bash's brace expansion makes>].
// The attribution guard reads body files from these words. Exits 1 when the parser fails.
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setFlagsFromString } from "node:v8";

const PARSERS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "parsers");
const SHELLS = new Set(["bash", "powershell"]);

// A word built at run time: its source, the literal text before its first expansion, its text with
// a NUL for each expansion, and whether it can leave no word at all (PowerShell passes no
// argument for $null or an empty array). A PowerShell argument becomes several only where it can
// be empty: a whole variable holding an array.
function dynamic(node, prefix = "", canBeEmpty = true, shape = "\0") {
  return { dynamic: node.text, prefix, shape, canBeEmpty, canBeMany: canBeEmpty };
}

// PowerShell text with a NUL for each variable, `${...}` or `$(...)` in it. An automatic variable
// (`$$`, `$^`, `$?`) is one part, and any other `$` counts as one too, so no variable is read as text.
function psShape(text) {
  return text.replace(/\$\{[^}]*\}|\$\([^)]*\)|\$[$^?]|\$[\p{L}\p{N}_:]+|\$/gu, "\0");
}

// Bash is read by mvdan.cc/sh's parser, built to WebAssembly from tools/shell-words-bash, which
// prints the result object itself.
async function bashWords(command) {
  globalThis.crypto ??= (await import("node:crypto")).webcrypto;
  await import(pathToFileURL(path.join(PARSERS, "go-wasm-exec.mjs")).href);
  const go = new globalThis.Go();
  const module = readFileSync(path.join(PARSERS, "shell-words-bash.wasm"));
  const { instance } = await WebAssembly.instantiate(module, go.importObject);
  globalThis.shellWordsInput = command;
  await go.run(instance);
  const result = JSON.parse(globalThis.shellWordsOutput);
  // The parser drops a CR that bash keeps in the word, so a command holding one cannot be trusted.
  if (command.includes("\r")) result.error = true;
  return result;
}

// PowerShell: the literal value of one command element, or a dynamic marker.
const PS_SKIP = new Set(["command_argument_sep", "redirection", "file_redirection_operator"]);

function psUnescape(text) {
  return text.replace(/`(.)/gs, "$1");
}

function psWord(node) {
  if (node.type === "generic_token" || node.type === "command_parameter" || node.type === "command_name") {
    const expands = node.text.search(/[*?$]/);
    if (expands < 0) return psUnescape(node.text);
    const prefix = node.text.slice(0, node.text.search(/[*?$`]/));
    return dynamic(node, prefix, prefix === "" && node.text.startsWith("$"), psShape(node.text));
  }
  if (node.type === "verbatim_string_characters" || node.type === "verbatim_string_literal") {
    return node.text.slice(1, -1).replace(/''/g, "'");
  }
  if (node.type === "expandable_string_literal") {
    // A string is always one argument, whatever it expands to. The grammar gives no child for a
    // variable whose name is not ASCII (`"$été"`), which PowerShell still expands.
    if (node.namedChildren.length || /(?<!`)\$[\p{L}\p{N}_]/u.test(node.text)) {
      return dynamic(node, /^"([^$`"]*)/.exec(node.text)?.[1] ?? "", false, psShape(node.text.slice(1, -1)));
    }
    return psUnescape(node.text.slice(1, -1)).replace(/""/g, '"');
  }
  if (["array_literal_expression", "unary_expression", "string_literal"].includes(node.type)
      && node.namedChildren.length === 1) {
    return psWord(node.namedChildren[0]);
  }
  return dynamic(node);
}

function psCommand(node) {
  const words = [];
  const name = node.namedChildren.find((c) => c.type === "command_name" || c.type === "command_name_expr");
  // `& "C:\path\git.exe"` names the program in a string.
  const named = name?.type === "command_name_expr" && name.namedChildren.length === 1 ? name.namedChildren[0] : name;
  words.push(named ? psWord(named) : dynamic(node));
  const elements = node.namedChildren.find((c) => c.type === "command_elements");
  for (const child of elements?.namedChildren ?? []) {
    if (PS_SKIP.has(child.type)) continue;
    words.push(psWord(child));
  }
  return words;
}

// `$env:A = "1"`: the name as written, and the value when it is a plain word or string.
function psAssignment(node) {
  const [left, , right] = node.namedChildren;
  const literal = /^(["']?)([\w.-]*)\1$/.exec(right?.text ?? "");
  return { name: left?.text.trim() ?? "", value: literal ? literal[2] : dynamic(right ?? node) };
}

// The PowerShell grammar fails on a bare word joined to a quoted string that holds a bracket
// (`query='{a}'`), which PowerShell reads as one word. Moving the quote to the word's start
// (`'query={a}'`) reads the same, so a failed parse is tried once more that way.
const PS_JOINED_QUOTE = /(^|[\s;|(])([A-Za-z_][\w.-]*=)(['"])/g;

// It also fails on a bare word that starts with a variable and goes on as a path (`$env:TEMP\a.zip`), which
// PowerShell reads as the same text in double quotes when only these characters follow the variable. Any other leaves
// the word unread, as PowerShell splits at some and joins at others, and on Linux expands `*`, `?` and `[`.
const PS_BARE_PATH = /^[\\/][\p{L}\p{N}_.\\/$:~+=@%-]*(?=[ \t\r\n;|&)]|$)/u;

// The string a node lies in, or is.
function stringAround(node) {
  let each = node;
  while (each && each.type !== "string_literal") each = each.parent;
  return each;
}

// The source with each such word in double quotes, and where those words then lie. The failed parse still tells a
// variable from the same text inside a string.
function quoteBarePaths(source, root) {
  const spans = [];
  let quoted = "";
  let done = 0;
  for (const variable of root.descendantsOfType("variable")) {
    const { startIndex, endIndex } = variable;
    const rest = PS_BARE_PATH.exec(source.slice(endIndex));
    const isWordStart = /[ \t\r\n]/.test(source[startIndex - 1] ?? "");
    if (startIndex < done || !rest || !isWordStart || stringAround(variable)) continue;
    quoted += source.slice(done, startIndex);
    const word = `"${source.slice(startIndex, endIndex)}${rest[0]}"`;
    spans.push([quoted.length, quoted.length + word.length]);
    quoted += word;
    done = endIndex + rest[0].length;
  }
  return { quoted: quoted + source.slice(done), spans };
}

// Whether a string lies at exactly this place, so a quote put there opened one and closed none.
function isString(root, [start, end]) {
  const string = stringAround(root.descendantForIndex(start, end - 1));
  return string?.startIndex === start && string.endIndex === end;
}

// After a backtick, `--%`, a CR on its own or a space character other than space and tab (U+0085 is one to PowerShell,
// though not to `\s`), the grammar can join words or commands that PowerShell splits, and report no error.
const PS_SPLIT_UNSEEN = /`|--%|\r(?!\n)|[^\S \t\r\n]|\u0085/;

// The source's tree, or that of its spelling with the paths quoted when only that one parses. A source the grammar
// can misread without an error gets no second reading, so it stays unread.
function parsePowershell(parser, source) {
  const tree = parser.parse(source);
  if (!tree.rootNode.hasError || PS_SPLIT_UNSEEN.test(source)) return tree;
  const { quoted, spans } = quoteBarePaths(source, tree.rootNode);
  const moved = parser.parse(quoted);
  return !moved.rootNode.hasError && spans.every((span) => isString(moved.rootNode, span)) ? moved : tree;
}

async function powershellWords(command) {
  // The grammar's lexer is one 460 KB function that V8's optimizing compiler can take 2.5 GB to
  // compile, so only the baseline compiler runs. It takes both flags: set here, `--liftoff-only`
  // would not turn them on, as it does on the command line.
  setFlagsFromString("--no-wasm-tier-up");
  setFlagsFromString("--no-wasm-dynamic-tiering");
  const { Parser, Language } = await import(pathToFileURL(path.join(PARSERS, "web-tree-sitter.mjs")).href);
  await Parser.init({ locateFile: (name) => path.join(PARSERS, name) });
  const parser = new Parser();
  parser.setLanguage(await Language.load(path.join(PARSERS, "tree-sitter-powershell.wasm")));
  // PowerShell takes typographic quotes as quotes; the grammar knows only the plain ones.
  const source = command.replace(/[“”„]/g, '"').replace(/[‘’‚‛]/g, "'");
  let tree = parsePowershell(parser, source);
  if (tree.rootNode.hasError) {
    const moved = parsePowershell(parser, source.replace(PS_JOINED_QUOTE, "$1$3$2"));
    if (!moved.rootNode.hasError) tree = moved;
  }
  let unreadable = tree.rootNode.hasError;
  const commands = [];
  const assignments = [];
  (function walk(node) {
    if (node.type === "assignment_expression") assignments.push(psAssignment(node));
    if (node.type === "command") commands.push(psCommand(node));
    // An array's words reach a command later, wherever it runs, and after `--%` the program
    // splits the raw text by its own rules: either makes the command unreadable.
    if (node.type === "array" || node.type === "stop_parsing") unreadable = true;
    for (const c of node.namedChildren) walk(c);
  })(tree.rootNode);
  return { error: unreadable, commands, assignments };
}

export async function shellWords(shell, command) {
  return shell === "bash" ? bashWords(command) : powershellWords(command);
}

// Node gives this module its real path, symlinks resolved, so the path it was started by is
// resolved too before the two are compared.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const shell = process.argv[2];
  if (!SHELLS.has(shell)) {
    console.error("usage: node shell-words.mjs bash|powershell < command");
    process.exit(1);
  }
  try {
    console.log(JSON.stringify(await shellWords(shell, readFileSync(0, "utf8"))));
  } catch (error) {
    console.error(`shell-words: ${error.message}`);
    process.exit(1);
  }
}
